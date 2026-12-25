# Install on Windows

For Windows 10 or 11, 64-bit. You need nothing else: no Node, no Docker, no commands.

## Install

1. Download [opendeco-windows.zip](https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-windows.zip).
2. Right-click it, choose **Extract All**, and pick a folder only you can read, such as one in your user folder. Not a OneDrive folder: the panel's settings hold your passwords.
3. In the extracted **Deco Panel** folder, double-click **Start Deco Panel**. If Windows says it protected your PC, that is because the file is not signed: choose **More info**, then **Run anyway**.
4. Answer the questions. You can start with the demo and switch to your real Deco later.
5. Your browser opens the panel. Log in with the panel password you just chose.

Keep the black window open while you use the panel.

## Every day

- **Start:** double-click **Start Deco Panel**. If it is already running, this only opens the browser.
- **Stop:** press Ctrl+C in the black window. If it asks to terminate the batch job, type `Y`.
- **Change your answers,** such as what the panel may change: stop the panel, double-click **Change settings**, then start it again.
- **Start with Windows:** press Windows+R, type `shell:startup` and press Enter. Put a shortcut to **Start Deco Panel** in the folder that opens.

> [!WARNING]
> Never stop the panel, close its window, or let the PC sleep or restart while a change is running or waiting for **Keep Changes** / **Revert**. The panel undoes a bad change itself, and it cannot do that when it is not running. If it happens, start the panel again at once, or put the setting back in the Deco app.

## Use it from your phone

1. Choose "phones and other devices" when the setup asks (or run **Change settings**).
2. In Windows' Wi-Fi or Ethernet settings, set your home network's profile to **Private**.
3. If Windows Firewall asks about Node, allow it on **private** networks only.
4. On the phone, open the address shown in the black window, or use the [Android app](../README.md#android-app).

Reserve the PC's address in the Deco app (**Address Reservation**), or the address your phone uses can change.

## Wi-Fi or cable?

Wi-Fi is fine for looking around and for small changes such as the LED or a device's name. For changes to the internet connection, IPv6, LAN, DHCP or Wi-Fi, connect the PC to the main Deco with a cable and turn off any VPN. A PC that loses its own connection halfway cannot undo the change.

Schedules and backups only run while the panel is running and the PC is awake.

## Update

1. Stop the panel. Don't update while a change is running.
2. Download the new zip and extract it to a new place.
3. In your old **Deco Panel** folder, delete the folders `dist`, `drizzle`, `node` and `node_modules`. Leave `data`, `.env` and `start-mode`: they are your data and settings.
4. Copy everything from the new **Deco Panel** folder into the old one, replacing files.
5. Start it again from the old folder.

## Uninstall

Stop the panel and delete the folder, and the shortcut if you made one.

## Problems

| What you see | What to do |
|---|---|
| "Unzip the whole folder first" | You opened it inside the zip. Extract it first. |
| The panel shows devices you don't know | That is the demo. Run **Change settings** and choose your real Deco. |
| "Already running with this data folder" | Another panel window is open. Use that one, or stop it first. |
| The panel is locked after a wrong Deco password | Stop the panel, run **Change settings** with the right password, and start it. Wait 15 minutes, then enter it in the panel. More in [Recovery](safety.md#recovery-runbook). Don't keep trying, and don't start over in a new folder: that forgets the lock and can get your TP-Link ID locked. |
| The Deco app cannot log in | Press **Release for the app** in the panel. |
| "Port 47780 is already in use" | Another program has it. Docker Desktop and WSL can also hold it while they run. Open `.env` in Notepad, set `PORT=8780`, and start the panel again. |
| The phone cannot open the panel | Check the two network steps in [Use it from your phone](#use-it-from-your-phone). |

## What differs from Linux

The Speed Test cannot compare its result with the network card's link speed, the route trace does not report the path MTU, and on a non-English Windows some ping failures show as plain packet loss.

## With your own Node

You can also run the [server bundle](https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz) with Node 22.19 or newer. In PowerShell (type `npm.cmd` if it says that running scripts is disabled):

```powershell
curl.exe -LO https://github.com/ParallaX07/OpenDeco/releases/latest/download/opendeco-server.tar.gz
tar -xzf opendeco-server.tar.gz
cd opendeco
npm ci --omit=dev
npm run launch
```

`npm run launch` asks the same questions the first time and starts the panel after that.

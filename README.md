# Casement

A free, open source bar for Windows 11. It replaces the taskbar with a row of small islands in the colours of your wallpaper, with a pill in the middle that shows whatever is happening: the song that is playing, a timer, your next meeting. Press the Windows key for a launcher that also does sums and timers, and Alt+Tab for a window switcher you can type into.

![Casement over a painted sunset wallpaper](docs/bar.png)

## What it does

- **The bar.** Your open apps, processor and memory, the date and time, the weather, volume, battery and a world clock, each in its own island. Put it at the top or the bottom of the screen. Maximised windows stop at its edge, and it steps aside for full-screen games and videos.
- **The pill.** At rest it shows the time. When music plays, it shows the cover and title, or the words as they are sung. A timer counts down in it, and a meeting takes it 30 minutes before it starts. Rest the pointer on it and it opens: the player, the weather, a timer, your week, to-dos and a stash for files.
- **Wallpaper colours.** Casement picks a dark base and an accent from your wallpaper, and every island and panel follows when you change it.
- **The launcher.** Tap the Windows key and type. It finds apps, open windows and settings, works out `18% of 240`, starts `timer 10 min` or `focus 25`, adds `todo call bank` or `Gym Fri 7am`, and searches the web. Enter runs the first result.
- **The switcher.** Alt+Tab shows every window as a picture of how it looks now. Type a letter or two of its name to narrow the list, and let go of Alt to switch. Delete closes the selected window.
- **Calendars.** Paste the private iCal address of a Google or Outlook calendar in settings, and its events fill your week.

Casement has no account, no licence key and no analytics. It goes online only for what you use: the forecast from [Open-Meteo](https://open-meteo.com), synced lyrics from [LRCLIB](https://lrclib.net), and the calendar addresses you add. Windows, files and media stay on your PC.

## Install

Download the Casement Setup installer from the [releases](../../releases) and run it. It installs for your user only and needs no administrator. Windows SmartScreen may warn about an unsigned installer; choose More info, then Run anyway.

To uninstall, use Settings, Apps, Installed apps. Quitting Casement always puts the Windows taskbar back.

## Build it yourself

You need Node.js 22 and the .NET 8 SDK.

```sh
npm install
npm test          # the calculator, calendar, quick-add, palette and lyrics logic
npm run dist      # builds the helper and the installer into release/ (on Windows)
npm start         # runs the app; on macOS or Linux it uses sample data
npm run preview   # serves the pages with sample data at http://localhost:5173/renderer/bar.html
```

The GitHub Actions workflow builds the installer on every push, and attaches it to a release when you push a tag such as `v0.1.0`.

## How it is built

Casement has two parts that talk over standard input and output, one JSON message per line.

- `src/` is an Electron app in TypeScript. The main process keeps the state (settings, to-dos, timer, calendar, weather) and pushes it to four pages: the bar, the launcher, the switcher and settings. The bar window is taller than the bar so panels can unfold, and clicks pass through its empty parts.
- `helper/` is a small C# program for what only Windows can do: the keyboard hook for the Windows key and Alt+Tab, the list of windows with their icons and pictures, the media session, volume, the wallpaper, the reserved strip at the screen edge, and hiding the taskbar. When the app quits or crashes, the helper's input closes and it restores the taskbar.

`src/shared/` holds the parts that need no Windows at all and are covered by tests.

## Not there yet

- Login codes from notifications. Reading notifications needs a packaged (MSIX) app identity.
- Signing in to Google or Outlook. Calendars come from their iCal addresses instead.
- Native ARM builds. The x64 build runs on Windows on ARM through emulation.
- A larger widget library. Widgets are small functions in `src/renderer/bar.ts`; contributions are welcome.

## Legal

Casement is an independent project, written from scratch. It is not made by, endorsed by or affiliated with Microsoft or any other company. Windows is a trademark of Microsoft Corporation. Casement uses no other product's name, logo, artwork or code. Its icons are its own, and the preview wallpaper is an original painting made for this project.

Released under the [MIT licence](LICENSE).

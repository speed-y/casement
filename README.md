# Casement

A free, open source bar for Windows 11. It replaces the taskbar with a row of small islands in the colours of your wallpaper, with a pill in the middle that shows whatever is happening: the song that is playing, a sign-in code, a message, a timer, your next meeting. Press the Windows key for a launcher that also does sums and timers, and Alt+Tab for a window switcher you can type into.

![Casement over a painted sunset wallpaper](docs/bar.png)

## What it does

- **The bar.** Your open apps, processor and memory, the date and time, the weather, volume, battery and a world clock, each in its own island. Put it at the top or the bottom of the screen. Maximised windows stop at its edge, and it steps aside for full-screen games and videos.
- **The pill.** At rest it shows the time. When music plays, it shows the cover and title, or the words as they are sung. A sign-in code from a text or email notification appears with its countdown; click it to copy. New messages show for a few seconds, a timer counts down, and a meeting takes the pill 30 minutes before it starts. Rest the pointer on it and it opens: the player, the weather, a timer, your week, to-dos and a stash for files.
- **Wallpaper colours.** Casement picks a dark base and an accent from your wallpaper, and every island and panel follows when you change it.
- **The launcher.** Tap the Windows key and type. It finds apps, open windows and settings, works out `18% of 240`, starts `timer 10 min` or `focus 25`, adds `todo call bank` or `Gym Fri 7am`, and searches the web. Enter runs the first result.
- **The switcher.** Alt+Tab shows every window as a picture of how it looks now. Type a letter or two of its name to narrow the list, and let go of Alt to switch. Delete closes the selected window.
- **Quick chat.** Press Win+Alt+Space, or Tab in the launcher, and ask Claude, ChatGPT or Grok. Claude and ChatGPT can use the plan you already pay for, through Anthropic's Claude Code and OpenAI's Codex command-line tools (install one and sign in once). Grok, and Claude or OpenAI billed by use, take an API key, kept encrypted on your PC.
- **Calendars.** Sign in to Google Calendar or Outlook (read-only), or paste a private iCal address. Events fill your week.
- **99 widgets.** System (disks, network speed, latency, uptime, graphics card, temperatures, busiest apps, brightness, microphone, keep awake, device batteries), time (week number, countdowns, world clocks, moon phase), weather (air quality, pollen, UV, sunrise, next rain), money (crypto, exchange rates, stocks, gold), developer (GitHub activity, stars, pull requests, notifications, Actions, npm, crates.io, PyPI, Docker, status pages, Vercel), news (Hacker News, any RSS feed, Wikipedia), services (Stripe and Gumroad sales, Plausible visitors, Todoist, YouTube), AI (Claude Code and Codex plan limits read from your PC, OpenAI and Claude API spend, Grok credits) and custom widgets that show a figure from any JSON address.

Casement has no account, no licence key and no analytics. It goes online only for what you turn on: the forecast from [Open-Meteo](https://open-meteo.com), synced lyrics from [LRCLIB](https://lrclib.net), your calendars, and the widgets you add. Widget keys are encrypted for your Windows user and sent only to their service. Notifications are read on your PC and never leave it.

## Install

Download the Casement installer for your PC (x64, or arm64 for Windows on ARM) from the [releases](../../releases) and run it. It installs for your user only and needs no administrator. Windows SmartScreen may warn about an unsigned installer; choose More info, then Run anyway.

To uninstall, use Settings, Apps, Installed apps. Quitting Casement always puts the Windows taskbar back.

## Build it yourself

You need Node.js 22 and Rust (stable), on Windows.

```sh
npm install
npm test                         # launcher maths, quick-add and widget helpers
cargo test -p casement-core      # (in src-tauri) calendars, colours, lyrics and sign-in code detection
npm run dist                     # builds the installer into src-tauri/target/release/bundle/nsis
npm run preview                  # the pages with sample data at http://localhost:5173/renderer/bar.html, on any OS
```

The GitHub Actions workflow builds x64 and arm64 installers on every push, runs the x64 build on a real Windows machine as a smoke test, and attaches the installers to a release when you push a tag such as `v0.2.0`.

### Google and Outlook sign-in

Signing in needs an app registration with each provider, which is free:

- **Google:** in Google Cloud, enable the Calendar API, configure the consent screen, and create an OAuth client of type *Desktop app*.
- **Microsoft:** in Microsoft Entra, register an app for personal and work accounts, add the *Mobile and desktop* platform with the redirect URI `http://localhost`, and allow public client flows.

Put the IDs in Casement's settings under App registrations, or set the repository secrets `CASEMENT_GOOGLE_CLIENT_ID`, `CASEMENT_GOOGLE_CLIENT_SECRET` and `CASEMENT_MICROSOFT_CLIENT_ID` so the CI builds include them. iCal addresses work without any of this.

## How it is built

Casement is one [Tauri](https://tauri.app) app: a Rust process that shows web pages in Windows' built-in WebView2, so the installer is small and it uses little memory.

- `src-tauri/src/` is the Rust side. Background threads watch Windows and keep one state that is pushed to the pages. `native/` holds the Windows parts: the keyboard hook for the Windows key and Alt+Tab, the window list with icons and pictures, the media session, volume, system figures, the wallpaper, the notification reader, the reserved strip at the screen edge, and hiding the taskbar. The bar window is taller than the bar so panels can unfold; clicks pass through it everywhere except the islands and panels the page reports.
- `src-tauri/core/` holds the logic that needs no Windows APIs, with its tests: iCalendar parsing, wallpaper colours, synced lyrics, toast text and sign-in code detection.
- `src/renderer/` holds the four pages (bar, launcher, switcher, settings) and the widget library in `widgets.ts`.

Sign-in codes come from Windows' own notification database on your PC (`wpndatabase.db`), opened read-only. Windows offers an official API for this only to packaged Store apps.

## Legal

Casement is an independent project, written from scratch. It is not made by, endorsed by or affiliated with Microsoft or any other company. Windows is a trademark of Microsoft Corporation, and other service names belong to their owners; widgets only use those services' public APIs. Casement uses no other product's name, logo, artwork or code. Its icons are its own, and the preview wallpaper is an original painting made for this project.

Released under the [MIT licence](LICENSE).

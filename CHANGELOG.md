# Changelog

What changed in IDP Tracker, for the people who use it. Newest first, one short line per change. The app shows the latest versions in **Settings → About**.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.8.0] - 2026-12-21

### Changed
- Settings open on a short list of sections with their values; each opens on its own screen, and every change is saved at once (no Save button).

### Added
- Settings have "Send feedback": report a bug or suggest an idea to the team; it is sent when you are online.

### Fixed
- The app opens (online) even when the browser's storage for offline files is broken.

## [1.7.0] - 2026-12-20

### Changed
- Each environment has its own colour; the switcher in the top bar opens a list inside the app.
- Settings list environments by name; tap one to rename or delete it, or tap "+ New environment".

### Added
- Add your 1-1 dates in Reports: see progress since the last 1-1 next to the time before it, a "Since last 1-1" period, and markers on the chart.

## [1.6.0] - 2026-12-20

### Added
- Sign in with Google in Settings to see your activities and environments on all your devices.

### Changed
- Environments have only a name now.

### Removed
- Sync with Google Sheets. Your activities stay on the device.

### Fixed
- An older change from a phone that was offline no longer overwrites a newer change made on another device.
- Tapping Sync after a failed upload no longer sends an old version of an activity you changed again since.
- Importing a file that writes a new topic in different capital letters now gives one topic, not several.
- Removing an environment also removes its failed uploads, and the warning counts them.

## [1.5.0] - 2026-12-19

### Changed
- Close any window by tapping outside it, with Back on the phone or Escape; if you made changes, the app asks before discarding them.

## [1.4.0] - 2026-12-19

### Added
- Share a link from another app straight into the Add form (Android).
- Long-press the app icon to add an activity or open Reports (Android).
- When you open the app in a browser, it shows how to install it.
- See the version and the latest changes in Settings, and check for updates there.
- If a new version comes out while the app is open, a small bar offers it.

### Fixed
- The highlight in the bottom bar always follows the open tab.

## [1.3.0] - 2026-12-19

### Added
- Edit an activity with the pencil button.
- The app opens on the tab you used last.

## [1.2.0] - 2026-12-18

### Added
- Environments keep separate sets of activities, for example Main and Test.
- Changes made offline are uploaded when the connection returns.
- Import explains what was added, skipped or fixed.

### Changed
- An activity marked Done turns green and folds away.
- Hold the delete button to remove an activity.

### Fixed
- Reports count a completed activity on the day it was completed.

## [1.0.0] - 2026-12-17

### Added
- First version: track activities, search the library, see reports and save them as PDF.
- Dark and light themes, JSON backup and optional Google Sheets sync.

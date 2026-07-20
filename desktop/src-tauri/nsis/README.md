# NSIS Installer Assets

Place custom NSIS installer images in this directory before building the Windows installer.

## Required files

| File | Size | Description |
|---|---|---|
| `header.bmp` | 150×57 px | Banner shown at the top of installer pages |
| `sidebar.bmp` | 164×314 px | Sidebar image on the Welcome/Finish pages |

## Guidelines

- Use a dark navy background (`#070E28`) to match Synapse branding
- Include the Synapse wordmark and tagline ("Your second brain")
- Format: 24-bit BMP (Windows DIB format), no transparency

## Beta note

For the initial beta release, Tauri will use its default installer appearance if these files are absent.
Remove the `headerImage` and `sidebarImage` entries from `tauri.conf.json → bundle.windows.nsis` if
building without custom images.

<img width="128" height="128" alt="Crunchyroll Auto Skip" src="public/icon/logo-no-bookmark.png" />

# Crunchyroll Auto Skip

A Chrome extension that automatically skips Crunchyroll recaps, intros, and credits.

## Features

- Skip recaps, intros, and credits independently.
- Choose a delay from instant to 10 seconds.
- Cancel a pending skip by clicking the countdown or pressing `Esc`.
- Works across reloads, autoplay, and next-episode transitions.
- Runs locally and only requests access to Crunchyroll and extension storage.

## Install

1. Install dependencies and build the extension:

   ```bash
   npm install
   npm run build
   ```

2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose `.output/chrome-mv3`.

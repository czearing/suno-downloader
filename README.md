# suno-downloader

Automates Suno to generate songs and download the MP3s. Launches a real Edge browser via CDP (no bot flags), logs in once, then reuses the session.

## Setup

```bash
npm install
npm run install:browser   # downloads Playwright's Chromium (used for CDP only)
node src/index.js --login # opens Edge, log in to Suno, press Enter
```

## Usage

```bash
# Style prompt only — Suno writes the lyrics
node src/index.js --prompt "dark jazz, rainy night, melancholic trumpet"

# With lyrics
node src/index.js --prompt "dark jazz" --lyrics "The rain falls slow on empty streets..."

# Lyrics from a file
node src/index.js --prompt "dark jazz" --lyrics-file ./my-song.txt
```

## Options

| Flag | Default | Description |
|------|---------|-------------|
| `-p, --prompt` | required | Style/genre description |
| `-l, --lyrics` | — | Inline lyrics |
| `--lyrics-file` | — | Path to lyrics text file |
| `-c, --count` | 2 | Tracks to wait for |
| `-o, --output` | `./downloads` | Output folder |
| `-t, --timeout` | 300 | Max wait in seconds |
| `--login` | — | Re-authenticate |
| `--weirdness` | — | Weirdness level 0–100 |
| `--style-influence` | — | Style influence 0–100 |
| `--vocal-gender` | — | `male`, `female`, `mixed`, or `none` |
| `--exclude-styles` | — | Styles to exclude |

Songs download to `downloads/` as `<title>-<timestamp>-<n>.mp3`.

Set `SUNO_LYRICS` as an env var as an alternative to `--lyrics`.

# Video Converter

Desktop app (Windows/macOS) for batch re-encoding video files with selectable codecs and containers.

## Stack

- Electron + React + TypeScript, built with `electron-vite`
- FFmpeg (bundled via `ffmpeg-static` / `ffprobe-static`, no separate install needed)

## Video player and cutter

Each queued file has a **Preview / Trim** button that opens a built-in player. Play the video, use **Set start here** / **Set end here** at the current position (or type times like `90`, `1:30`, `00:01:30.5`), then **Apply trim**. Only that portion is converted, with its audio. Leaving Start or End blank means "from the beginning" or "to the end".

- **Convert mode** (default) re-encodes the cut with the codec/container you picked, so it's frame-accurate and works with any input codec.
- **Fast copy mode** (Processing → Fast copy) copies video and audio untouched: no re-encode, no quality loss, much faster. The cut starts at the nearest keyframe before your start time, and the source codecs must be supported by the container (Matroska accepts almost anything).

Chromium can't decode ProRes, DNxHR, MPEG-2, WMV, DivX, AC-3 and similar, so for those the player automatically builds a small H.264/AAC preview (same timeline, so trim times still line up). The conversion always uses your original file. Previews are temporary and deleted when the app quits.

## Effects (size, shape, images, blur)

**Output Settings → Add effects…** opens an editor with a live preview. The preview is rendered by the same ffmpeg filter graph the conversion uses, so what you see is what you get. Effects set there apply to every file in the queue; press **Edit** on a file's row to give just that file its own (shown as a badge on the row, with a × to go back to the shared ones).

- **Size** – keep the original size, pick a height (2160p … 360p), or type an exact width and/or height. Odd values are rounded to even numbers, which video codecs require.
- **Reformat** – change the frame shape (16:9, 9:16, 1:1, 4:5, 4:3, 3:4, 21:9). Choose how the picture fits: a blurred copy of itself as background, solid bars in a colour you pick, or crop to fill.
- **Images** – add as many logos, stickers or animated GIFs as you like (PNG, JPG, WebP, BMP, GIF; drop them on the panel or browse). Drag an image on the preview to place it and drag its corner square to resize it, or use the quick-position grid and number boxes. Set opacity, and optionally have it **glide** to another spot while it is on screen.
- **Blur / hide an area** – blur, pixelate, or cover with a solid colour. Draw the area on the preview, drag it to move it, drag its corner to resize it, or press **Whole picture**.
- **Only part of the video** – every image and blur area can have its own start and end time (seconds from the start of the converted clip, so they follow a trim). Leave them empty to show it for the whole video. "Start here" / "End here" use the frame shown in the preview, and the preview shows exactly what is on screen at that moment.
- **Order** – later items are drawn on top of earlier ones (and blur what is under them). Use the ▲ ▼ buttons to reorder.

Effects need re-encoding, so they are ignored in Fast copy mode. Settings that can't work for a queued file (for example a size above 8192) are explained in the panel and Convert stays disabled until they are fixed. Legacy DNxHD only allows a few fixed frame sizes; use a DNxHR profile with effects.

## Sound only (MP3, WAV) and frame rate

In the **Convert** tab, the Container list ends with **MP3 – sound only** and **WAV – sound only**. They save the sound of a video, or convert one audio format to another (MP3, WAV, M4A, FLAC, OGG and more can be added to the queue). MP3 is 96–320 kbps; WAV is 16-bit or 24-bit. Trimming and metadata work as for video; effects and video settings do not apply. A file with several sound tracks gives its first one.

The Convert tab never replaces an existing file. If the name is taken (by an earlier result, by another file in the queue such as `song.mp3` and `song.m4a`, or by the source itself), the new one is numbered, for example `song_converted (2).wav`, and the queue shows that name. A conversion that fails or is canceled removes its half-written file.

**Frame rate (FPS)** (Convert and Compress) keeps the source's rate or changes it: 23.976, 24, 25, 29.97, 30, 50, 59.94, 60, or any value from 1 to 240. Frames are dropped or repeated, so the video keeps its length and speed; raising the rate does not make motion smoother. It needs re-encoding, so it is not offered with Fast copy, and a QuickTime timecode track is not carried over to a new rate.

## Compress (smaller files)

Set **Output Settings → Processing** to **Compress (smaller file)** to shrink videos without picking codecs yourself.

- **By quality** – *High quality*, *Balanced* or *Small file*. Each level has a constant-quality target and is also capped at a share of the source's own bitrate (85%, 65%, 45%), so a video that was already heavily compressed can't come out bigger than it went in.
- **To a file size** – give a size in MB (shortcuts for 10, 25 – Discord and email –, 50, 100 and 500 MB) and every file is squeezed to come out at or under it. The bitrate is worked out from each file's own length (after any trim), with a little headroom, so results usually land at 80–95% of the limit. A target that's impossible for the length (the picture would fall below about 80 kbps) is refused with a message instead of producing a broken file.
- **Video format** – H.264 (plays everywhere) or H.265/HEVC (about 30–40% smaller at the same quality; older devices can't play it). Output is 8-bit, and MP4s are set up for streaming.
- **Picture size** – leave it alone, or bring bigger pictures down to 1440p, 1080p, 720p, 480p or 360p. Smaller pictures are never enlarged, and a resize you set in Effects wins.
- **Audio** – 192, 128, 96 or 64 kbps AAC, or remove the sound. Save as MP4 or MKV.

Finished rows show what was saved, for example `Done · 10.3 MB → 4.3 MB (58% smaller)`. Effects, trimming and per-file Edit all work with Compress. A file that is already very small, or has a very low bitrate, may not shrink much.

## Downloader (videos, music and playlists)

The **Download** tab saves videos and music from YouTube, Vimeo, SoundCloud and the many other sites [yt-dlp](https://github.com/yt-dlp/yt-dlp) understands. Paste a link and press **Look up**. The first time, the app fetches yt-dlp and a small JavaScript engine (checked against published checksums); **Update downloader** keeps it current as sites change.

- **Video** – pick the quality (best, 4K, 1440p … 360p; only heights the video actually has are offered) and the file type: **MP4** (H.264, plays everywhere), **MKV** (takes anything, so it always works), **WebM** (VP9/AV1 with Opus/Vorbis, when the site offers them) or **MOV** (H.264, for editors and Apple apps).
- **Audio only** – **MP3**, **WAV** (uncompressed 16-bit PCM), **FLAC**, **ALAC**, **M4A (AAC)**, **Opus**, **OGG Vorbis**, or the site's **original** audio untouched. The lossy formats take a bitrate. Title, artist and cover picture are embedded where the format can hold them (not in WAV or the untouched original). WAV works from any link, video or music; note that a site that streams compressed audio can't give more quality than that source, just in a bigger file.
- **Playlists** – a playlist, channel, album or SoundCloud set shows its items with durations; tick the ones you want, choose a format and download them all. Options: save into a folder named after the playlist, and number the files (`03 - Title.mp3`) so the order is kept. A video link that also names a YouTube playlist offers **Load the whole playlist**. Lists are capped at 500 items; private or deleted items are skipped and counted.
- **Queue** – two downloads run at a time, the rest wait; each can be cancelled, or use **Cancel all**. Finished files can be opened in their folder or sent to the **Convert** tab to trim or re-encode.

Limits: copy-protected (DRM) videos, private videos and anything that needs a login can't be downloaded; Vimeo links of the form `vimeo.com/<id>` are rewritten to the player link, which Vimeo doesn't gate. Only download what you own or have permission to save; downloading can breach a site's terms of service.

## Karaoke maker

The **Karaoke** tab turns any song (an audio file, or a video such as one saved from the Download tab) into a karaoke track and a karaoke video.

1. **Song** – choose or drop a file. Title and artist are filled in from its tags.
2. **Lyrics** – paste them, open a `.lrc`, `.srt`, `.vtt` or `.txt` file, or press **Find lyrics online**, which looks the song up on [LRCLIB](https://lrclib.net) (only the title, artist and length are sent). Lyrics with timing (`.lrc`, including word-by-word timing) are used exactly; plain lyrics are timed automatically from where the singer actually sings, which is a good guess but approximate. **Shift lyrics** nudges timed lyrics earlier or later.
3. **What to make** – a **karaoke video** (MP4, 720p or 1080p: two rows of lyrics that take turns, words that fill with colour as they are sung, a title card, and a 3-2-1 before long instrumental breaks; on a colour theme, your own picture, or the song's own video dimmed behind the words, with the original singer optionally left in quietly as a guide), a **music-only track** and/or a **singer-only track** (WAV, MP3 320 kbps or FLAC).

**Background music sound** – before making it, you can set the music's **volume** (25–150%), **bass** and **treble** (±10 dB) and **key** (up to 6 semitones higher or lower at the same speed, so the lyrics stay in time), next to the guide singer's level. These change the karaoke video and the music-only track; the singer-only track is left as it is. Boosts are kept from distorting by a limiter. With everything at its default the sound is untouched.

The singer is removed with Demucs (htdemucs, by Meta, MIT licence) running on your computer through ONNX Runtime. The first time, the app downloads the model (158 MB, pinned to one version and checked against its SHA-256); after that nothing leaves your machine except the optional lyrics search. A 4-minute song takes about a minute on a fast desktop CPU (measured on a 24-thread machine) and a few minutes on a laptop. Songs are limited to 12 minutes.

Limits: the result is as good as the AI separation. Clean studio recordings come out best, and faint traces of the voice or of reverb can remain. Lyrics are drawn with the Segoe UI font on Windows, so scripts it lacks may show missing characters. Lyrics are copyrighted; use them for your own karaoke.

## Spatial audio (3D headphones and 5.1 surround)

The **Spatial** tab turns the sound of any song or video (MP3, WAV, FLAC, M4A, MP4, MKV, MOV, WebM… of any length) into a mix with a sense of space.

**This is not Dolby Atmos or DTS:X.** Atmos is object based: a recording made for it carries separate sounds with 3D positions, and it is written with Dolby's licensed encoder. A stereo song or film soundtrack has no such positions, and FFmpeg cannot write Atmos. What the tab makes is:

- **3D for headphones** – a stereo mix that works on any headphones (WAV, FLAC, MP3 320 kbps or M4A/AAC).
- **5.1 surround** – for a home-cinema system or soundbar: Dolby Digital Plus (`.eac3`), Dolby Digital (`.ac3`), **DTS** (`.dts`), FLAC or WAV. These are ordinary 5.1 mixes in those formats, made at 48 kHz as cinema and TV equipment expects. DTS is written with FFmpeg's DTS encoder, which is still marked experimental: it plays in VLC and most players, but its quality is a little below Dolby's.

You choose what you get: either or both sounds, as **sound files**, and, for a file with a picture, as a **video** (the original picture copied untouched, so it is quick and loses no quality, with the new sound as audio tracks: the 3D one first, then the 5.1 one; pick the track in your player). The video is saved as MP4 when everything fits in it and as MKV otherwise (DTS, FLAC and WAV need MKV), or in the type you choose.

How: the sound is split into voice, drums, bass and instruments with the same Demucs model the Karaoke tab uses (downloaded once, shared between the two tabs). Each part is then placed: the voice mostly in the centre speaker, drums wide in front with their room sound behind, the bass in the front speakers and the bass channel (low notes only), and the instruments moved towards the back by an amount you pick (**Front stage**, **Immersive** or **Around you**). The rear speakers play a few milliseconds late so voices still seem to come from the front. For headphones, the five speakers are heard through a simple model of a head (the far ear hears a sound slightly later, quieter and duller; sounds from behind lose brightness) plus a few faint room echoes. It is a generic head, not your own, so the effect varies from person to person. The result is made as loud as the original, with peaks rounded off so it does not clip.

Long files: the sound is worked on in overlapping two-minute pieces that are faded into each other and sent straight to the encoders, so a film needs no more memory than a song. Separating runs several times faster than real time on a fast computer, so a two-hour film takes on the order of half an hour there and longer on a laptop. Only one file can be processed at a time (also across the Karaoke tab). Only the first audio track of a file is used. A canceled or failed job leaves no half-made files.

## Supported output containers

`.mov`, `.mkv`, `.mp4`, `.avi`, `.ts`, `.m2ts`, `.webm`

The codec and audio dropdowns are filtered to whatever is actually valid for the selected container (e.g. WebM only offers VP8/VP9 + Vorbis; ProRes/DNxHR only offer `.mov`/`.mkv`), so it's not possible to pick a combination ffmpeg can't produce.

## Supported video codecs

- **ProRes** (`.mov`/`.mkv` only): Proxy, LT, 422, 422 HQ, 4444, 4444 XQ (alpha on 4444/4444 XQ)
- **DNx** (`.mov`/`.mkv` only): DNxHR LB/SQ/HQ/HQX/444, legacy DNxHD
- **Delivery**: H.264, H.265/HEVC
- **Web (VPx)**: VP8, VP9, Theora
- **Legacy/compatibility**: MPEG-2, MPEG-4 Part 2, DivX, Xvid, WMV, Motion JPEG
- **Uncompressed/lossless** (`.mov`/`.mkv` only): Uncompressed 8-bit (v308) / 10-bit (v410), Animation (QTRLE, alpha), PNG (alpha)

Not included: **VP3, VP5, VP6** — the bundled ffmpeg build can only *decode* these, not encode them, so there's no way to produce output in these formats. **DivX** and **Xvid** aren't distinct algorithms in ffmpeg (both are MPEG-4 Part 2); DivX is offered as the same encoder tagged for DivX-compatible players, while Xvid uses its own dedicated encoder for better quality.

## Supported audio codecs

Copy (lossless passthrough), AAC, MP3, FLAC, Ogg Vorbis, AC-3/A52, DTS, WMA, uncompressed PCM (16/24-bit), or no audio. DTS uses ffmpeg's experimental encoder — it works, but quality/compatibility is a step behind a real DTS licensor's encoder.

Alpha channel, metadata, and timecode preservation (`.mov` only — no other container here has an equivalent track type) are also configurable per conversion.

## Development

```bash
npm install
npm run dev
```

## Build installers

```bash
npm run dist:win   # Windows NSIS installer
npm run dist:mac   # macOS DMG
```

## Type checking

```bash
npm run typecheck
```

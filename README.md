<div align="center">
  <img src="docs/logo.png" alt="Hubert, a pink blubber fish with round glasses" width="160">

  # Hubert

  **A native desktop dashboard and voice control for your coding agents.**

  Watch live [jcode](https://github.com/1jehuang/jcode), [Claude Code](https://claude.com/claude-code), [Codex](https://github.com/openai/codex), [Cursor](https://cursor.com), [oh-my-pi](https://github.com/can1357/oh-my-pi), [Pi](https://pi.dev) and [OpenCode](https://opencode.ai) sessions, changed files, commands and diffs in one window. Talk to your agents instead of hunting for terminals.

  [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
  ![Runtime: Bun](https://img.shields.io/badge/runtime-Bun%201.3%2B-black)
  ![Platform: Linux | macOS](https://img.shields.io/badge/platform-Linux%20%7C%20macOS-lightgrey)

  [Install](#install) · [Features](#features) · [Voice](#voice-control) · [Settings](#settings) · [Configuration](#configuration) · [Contributing](CONTRIBUTING.md)
</div>

![Hubert's live diff view next to the list of changed files](docs/screenshot.png)

## Features

- **Agents.** Every active session across your coding agents, working or idle, and what it just did. Click a jcode agent to focus its tmux window.
- **Live diff.** Line-numbered, color-coded changes against `HEAD`, including untracked files. Refreshes about every 1.5 seconds.
- **Change map.** Per-repository graph linking agents to changed files, with edit counts from observed journal edit tools.
- **Commands.** Recent completed Bash calls with duration, a failures filter, and expandable raw command and error output.
- **Voice control.** Push to talk: "focus snail", "what is snake doing", "tell llama to review the nav". Actions that change things ask first.
- **Settings.** Hold or toggle to talk, a rebindable in-app shortcut, saved on your device.
- **Its own window.** GTK4 + WebKitGTK app window, not a browser tab. Local-only, nothing is sent anywhere unless you configure a cloud speech provider.

Hubert reads each agent's local session files plus git state for repositories that have a live agent. A session is **working** after recent transcript activity and **idle** when quiet.

## Install

**Requires:** [Bun](https://bun.sh) 1.3+, git, Python 3 with PyGObject, and WebKitGTK 6.

```sh
# Fedora
sudo dnf install python3-gobject webkitgtk6.0
# Debian / Ubuntu
sudo apt install python3-gi gir1.2-webkit-6.0

git clone https://github.com/red0-x/hubert.git
cd hubert
bun install
./hubert.sh
```

`hubert.sh` starts the local server on `127.0.0.1:7777` and opens the window. Running it again focuses the existing window. Optional: run `./install.sh` once to add a user-level desktop launcher (it writes only `~/.local/share/applications/hubert.desktop`, nothing system-wide, and does not start Hubert). Optional: [ffmpeg](https://ffmpeg.org) for voice input, tmux for focusing agents, [lazygit](https://github.com/jesseduffield/lazygit) for the lazygit button, Hyprland for window arrangement.

macOS has no WebKitGTK window yet. Run `bun start` and open `http://127.0.0.1:7777`. This is untested.

## Supported agents

| Agent | Shows up | Focus (tmux) | Send message | Interrupt | Verified |
| --- | --- | --- | --- | --- | --- |
| [jcode](https://github.com/1jehuang/jcode) | `~/.jcode` | yes | yes | yes, via the [jcode SDK](https://www.npmjs.com/package/@1jehuang/jcode-sdk) | live |
| [Claude Code](https://claude.com/claude-code) | `~/.claude/projects` | no | yes, `claude -p --resume` | no | real files |
| [Codex](https://github.com/openai/codex) | `~/.codex/sessions` | no | yes, `codex exec resume` | no | real rollout file |
| [oh-my-pi](https://github.com/can1357/oh-my-pi) | `~/.omp/agent/sessions` | no | yes, `omp --print --resume` | no | docs only |
| [Pi](https://pi.dev) | `~/.pi/agent/sessions` | no | yes, `pi --print --session` | no | docs only |
| [OpenCode](https://opencode.ai) | `~/.local/share/opencode/opencode.db` (1.17+) | no | yes, `opencode run --session` | no | docs only |
| [Cursor](https://cursor.com) | `~/.cursor/projects/*/agent-transcripts` | no | no | no | docs only |

Message sending runs behind the same confirm gate as everything that changes things. jcode goes through its harness transcript; the other agents are resumed non-interactively through their own CLI (`claude -p --resume`, `codex exec resume`, `omp --print --resume`, `pi --print --session`, `opencode run --session`) in the agent's working directory. The Claude Code and Codex commands come from their installed `--help`; the others follow published docs. None has been run against a real session, so a resumed turn may still ask for approval or refuse when the session is already running. Interrupt remains jcode-only.

Interrupting needs the jcode harness bridge. `hubert.sh` starts `jcode api-bridge` for you if it is not already running.

## Voice control

Hold the mic button (or your shortcut) and speak. Simple requests such as focusing an agent or asking for status use a fast grammar. Anything else goes to **DeepSeek Flash through jcode**, without model tools: it proposes a short plan, which Hubert checks against live agents and windows before running it. `HUBERT_BRAIN_MODEL` and `HUBERT_BRAIN_PROVIDER` still override the default. If the DeepSeek route is unavailable, Hubert reports that rather than silently choosing another paid model.

- Focus and status run immediately. Sending a message and interrupting an agent need a click on **Do it**. Moving, resizing and sending windows to another workspace run immediately.
- Hubert does **not** open or close windows or agents by voice. Hyprland arrangement is limited to validated move, resize and send-to-workspace, and those run without a confirm click (addresses are checked against live windows, bounds are enforced).
- While you hold the mic, a provisional draft of your words appears (local connectors only, never billed cloud STT). It is display-only. The final transcript on release is the only thing that acts.
- Spoken replies: WebKitGTK has no speech synthesis, so Hubert speaks through the local server. Run `./tts-setup.sh` once to install local neural voices. It needs `uv` (https://docs.astral.sh/uv/) and `curl`; playback needs `paplay` (PipeWire or PulseAudio). Kokoro (92 MB, default blend `af_heart:af_bella`, override with `HUBERT_TTS_KOKORO`, e.g. `af_sky`) is preferred, then Piper (`HUBERT_TTS_VOICE`), then the robotic `espeak-ng`. There is no pretrained anime-girl voice model to drop in. A true anime voice would need a voice clone trained on licensed audio. Pitch (default 1.5) lifts the voice. Settings lists your PipeWire speakers and microphones: the speaker is used per reply, the microphone sets the system default input (`pactl`).
- Choose a speech-to-text connector with `HUBERT_STT`:

| Variable | Purpose |
| --- | --- |
| `HUBERT_STT` | `whisper-socket`, `command`, `openai-compatible`, `groq`, `openai`, or `deepgram`. Default is the first configured **local** connector. |
| `HUBERT_STT_SOCKET` | Warm local Whisper Unix socket. Defaults to `HUBERT_DEFAULT_SOCKET`, or `~/.jcode/dictation/whisper.sock` when present |
| `HUBERT_DEFAULT_SOCKET` | Fallback warm socket when `HUBERT_STT_SOCKET` is unset |
| `HUBERT_STT_COMMAND` | Local command with a `{wav}` placeholder, e.g. `whisper-cli -m model.bin -f {wav}` |
| `HUBERT_STT_URL`, `_KEY`, `_MODEL` | Local OpenAI-compatible endpoint, optional key and model (used by `HUBERT_STT=openai-compatible` only) |
| `HUBERT_OPENAI_BASE` | Override the OpenAI base URL (default `https://api.openai.com/v1`) |
| `HUBERT_GROQ_BASE` | Override the Groq base URL (default `https://api.groq.com/openai/v1`) |
| `HUBERT_BRAIN` | Set `off` to disable model planning |
| `HUBERT_BRAIN_MODEL`, `HUBERT_BRAIN_PROVIDER` | Override the planning model |

Cloud providers also need `GROQ_API_KEY`, `OPENAI_API_KEY` or `DEEPGRAM_API_KEY`. Add a connector in [`voice/stt.ts`](voice/stt.ts).

### Global push to talk

A window-manager keybind can start and stop recording while Hubert is not focused. `hubert.sh ptt` POSTs to the local server, which broadcasts the state to every open window over SSE:

```sh
/path/to/hubert/hubert.sh ptt toggle   # or start / stop
```

On Hyprland, bind a toggle key, or a hold key with press and release:

```
# toggle
bind = SUPER, V, exec, /path/to/hubert/hubert.sh ptt toggle
# or hold: press records, release transcribes
bind = SUPER, V, exec, /path/to/hubert/hubert.sh ptt start
bindr = SUPER, V, exec, /path/to/hubert/hubert.sh ptt stop
```

The server must already be running (`./hubert.sh`). Other window managers work the same way as long as they can run a command on key press.

## Settings

Click the gear in the header. Pick **hold to talk** or **toggle to talk** and rebind the in-app shortcut. The shortcut works only while Hubert is focused. For a system-wide key, bind [`hubert.sh ptt`](#global-push-to-talk) in your window manager.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `HUBERT_PORT` | `7777` | Local server port |
| `HUBERT_TERMINAL` | first supported terminal | Command prefix for the lazygit button |
| `HUBERT_DEVTOOLS` | unset | Set to `1` for WebKit inspector in the window |
| `JCODE_HOME` | `~/.jcode` | jcode data directory |
| `CLAUDE_CONFIG_DIR` | `~/.claude` | Claude Code data directory |
| `CODEX_HOME` | `~/.codex` | Codex data directory |
| `CURSOR_HOME` | `~/.cursor` | Cursor data directory |

## Privacy and safety

The server binds to loopback and rejects foreign `Host` and `Origin` headers. Local speech connectors keep audio on your machine. Cloud connectors send it to the provider you chose. If the grammar cannot handle a request and the brain is on, the transcript, live agent names and recent tool activity go to the selected model through jcode. Set `HUBERT_BRAIN=off` to avoid that. Report vulnerabilities privately through GitHub security advisories.

## Known limits

- Edit counts come from recent journal tails and miss edits made through shell commands.
- Focus works for jcode agents in titled tmux panes. Other agents are shown but cannot be focused, messaged or interrupted.
- The command list reads jcode, Claude Code and Codex journals. Codex records shell calls as JS cells, so their duration is shown but ok/failed only when the cell itself errored (the exec exit code is not in the transcript). Omp, Pi, OpenCode and Cursor appear in the agent list and in changed files by working directory only.
- Voice has been tested with a local Whisper socket. Groq, OpenAI and Deepgram are covered by mock-server tests only.
- Recorded-clip transcription has been checked through the warm local Whisper socket with synthesized speech. Real microphone capture through the current WebKitGTK window remains unverified.
- Global push to talk is wired end to end (CLI -> server -> SSE -> window) and unit tested, but the actual Hyprland keybind has not been tried on a real session.

## Roadmap

Per-agent edit attribution · agent-to-agent relay with loop guards · richer command history and stats · macOS window · command and edit parsing for Codex, omp, Pi, OpenCode and Cursor · message and interrupt for agents that gain a control API.

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests, project layout, and the rules that keep Hubert safe (local-only, no voice-driven window or agent creation or termination).

## License

[MIT](LICENSE)

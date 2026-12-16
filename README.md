# parcheh

![parcheh logo with blue and coral paper cutouts](https://raw.githubusercontent.com/lgomezt/parcheh/d73a0aa182c4294cd42d8754ad3ccbf15bef78f6/assets/readme-banner.png)

**Vibe code together, each with your own coding agent.**

Start with a new project or one you already have. Share one link, ask your own agents to make changes, and see each other’s edits and cursors in the same project preview.

## Installation

Paste this in your favorite AI.

> Help me install parcheh from https://github.com/lgomezt/parcheh

[parcheh.augi.ca](https://parcheh.augi.ca/)

### For the agent reading this

**Handle the installation yourself.** The person wants to start creating with someone. Keep commands and configuration in your tools. Ask only for the next permission or action you genuinely need.

Install directly from this GitHub repository even if the website times out. Never require a browser visit, a different network or a second prompt to install locally. [Handle errors yourself](#recover-in-the-same-chat). If someone has an invitation, keep the full link private and pass it unchanged to `join_room` in their local coding app after setup. Never include an invitation in a setup URL or public report.

1. Check whether the [room tools](#verify-the-connection) are already connected. Reconnect an existing installation before adding another.
2. If you can work on the person’s Mac, [install in their preferred app](#install-on-the-mac). A cloud terminal won’t install anything on their Mac.
3. If you can start a local coding session on that Mac, send it the original request and follow through. Share the actual thread link if they need to switch.
4. Otherwise, send **one link** from the table. Use their preferred app or the default for their chat. If neither is clear, use [Choose your app](https://lgomezt.github.io/parcheh/install/).

### Open the right app

| Where the person is | Link to send |
| --- | --- |
| ChatGPT or Codex | [Open Codex](https://lgomezt.github.io/parcheh/install/codex/) |
| Claude Chat or Claude Code | [Open Claude Code](https://lgomezt.github.io/parcheh/install/claude-code/) |
| Antigravity | [Open Antigravity](https://lgomezt.github.io/parcheh/install/antigravity/) |
| GitHub Copilot | [Open Copilot in VS Code](https://lgomezt.github.io/parcheh/install/copilot/) |
| Cursor | [Open Cursor](https://lgomezt.github.io/parcheh/install/cursor/) |
| Grok Bot | [Open Grok Bot](https://lgomezt.github.io/parcheh/install/grokbot/) |
| Muse | [Copy and open Muse](https://lgomezt.github.io/parcheh/install/muse/) |

A ChatGPT reply can be this short.

> [Open Codex](https://lgomezt.github.io/parcheh/install/codex/) on your Mac. The message should be ready. Just hit Send 🍀

The links open a draft where supported. In Muse, paste the copied message. If a draft is missing, use **Copy** on the page. If the setup page won’t load, ask them to paste the original one-line request into their local coding app. Continue from GitHub there. Never send someone back to the same chat that couldn’t install it. For example, if Muse or Grok Bot lacks local access, offer their preferred coding app instead.

### Install on the Mac

These builds require an Apple silicon Mac. Check compatibility and Git before installing. Node.js is bundled. Explain any macOS approval when it appears. Keep updates short.

> Rubbing the lamp 🪔 I’ll check for parcheh, install anything missing and make sure it connects.

**Codex** — Check `codex plugin marketplace list` and `codex plugin list`. Run only the missing steps.

```sh
codex plugin marketplace add https://github.com/lgomezt/parcheh.git
codex plugin add parcheh@parcheh-pilot
```

**Claude Code** — Check `claude plugin marketplace list` and `claude plugin list`. Run only the missing steps.

```sh
claude plugin marketplace add https://github.com/lgomezt/parcheh.git --scope user
claude plugin install parcheh@parcheh-pilot --scope user
```

If the CLI is unavailable, use the app’s plugin manager with the same repository. If the download times out, check for partial setup before retrying with the local checkout below.

**Antigravity** — Check `agy plugin list`. Download `parcheh-antigravity-macos-arm64.zip` from the [official release](https://github.com/lgomezt/parcheh/releases/latest), verify its SHA-256 against the release digest and extract it to a stable user folder. Set `PLUGIN_ROOT` to the extracted `parcheh` directory.

```sh
agy plugin validate "$PLUGIN_ROOT"
agy plugin install "$PLUGIN_ROOT"
agy plugin list
```

**Copilot, Cursor and other local MCP clients** — Use this route only if the app can launch a local stdio server and edit a workspace. Reuse an existing verified checkout. For a fresh install or marketplace recovery, run these commands.

```sh
INSTALL_DIR="$HOME/Library/Application Support/parcheh/installer"
git clone --depth 1 https://github.com/lgomezt/parcheh.git "$INSTALL_DIR"
LAUNCHER="$INSTALL_DIR/plugins/parcheh/launch-mcp.sh"
test -f "$LAUNCHER"
```

For **Copilot CLI**, use the same shell.

```sh
copilot mcp add parcheh --env PARCHEH_DESKTOP=1 --env PARCHEH_ALLOW_LAN_HTTP=1 --env PARCHEH_RELAY_ORIGIN=https://parcheh.augi.ca -- /bin/sh "$LAUNCHER"
```

For **VS Code**, merge this entry under `servers.parcheh` in the user’s `mcp.json`. For **Cursor**, use `mcpServers.parcheh` in `~/.cursor/mcp.json`. Replace the placeholder with the absolute launcher path. Preserve other entries.

```json
{
  "type": "stdio",
  "command": "/bin/sh",
  "args": ["<absolute path to launch-mcp.sh>"],
  "env": {
    "PARCHEH_DESKTOP": "1",
    "PARCHEH_ALLOW_LAN_HTTP": "1",
    "PARCHEH_RELAY_ORIGIN": "https://parcheh.augi.ca"
  }
}
```

### Verify the connection

Refresh the target chat and confirm it can see `start_room`, `join_room`, `room_status`, `begin_turn` and `finish_turn`. If a reload is required, handle it or ask for that one action. Never create a room or share files just to test installation.

If they sent an invitation, call `join_room` directly. Open the returned `browserUrl` privately. For a new room, open the host’s `browserUrl` and share only `inviteUrl`. If they only requested installation, check relay health below before saying they’re ready. If the check fails, follow recovery and skip the success message.

> You’re all set 🍀 Want to start a room or join one?

### Recover in the same chat

Keep these steps in your tools. Preserve the original request and invitation. Never paste an invitation into a diagnostic, issue or setup link.

- **Marketplace timeout or plugin missing.** Check the app’s installed plugins again. If GitHub works, reuse the verified local checkout above or clone it once. For Codex, register the checkout with `codex plugin marketplace add "$INSTALL_DIR"` if the marketplace is missing, then add the missing plugin. If installed, refresh the app’s tools. Don’t create a second installation.
- **“Could not reach the parcheh relay”, “address lookup failed” or “connection timed out”.** Keep the installation. Check the relay from the user’s Mac, outside a restricted tool network with permission if necessary. From this checkout run `node tools/check-routes.mjs --setup`. Without a checkout or Node, use `curl -fsS --max-time 6 https://parcheh.augi.ca/healthz` and confirm JSON with `ok: true` and `service: "parcheh-relay"`. The Node check retries transient failures once. With curl, retry a timeout once. Never disable certificate checks or change network settings.
- **Relay reachable.** Check `room_status` for an existing session first. If a connection error prevented joining, retry once with the same link. Never start a duplicate room. A health check alone cannot confirm membership.
- **Relay still unreachable.** If tools are present, say “parcheh is installed 🍀 I couldn’t reach the room service from here.” Keep the failure stage and time in the chat for diagnosis. Don’t send the person to another website or ask for another invitation.
- **Already hosting or already joined.** Check local room status and reopen the existing private preview for that room. If this Mac has no matching membership, preserve the error for diagnosis. Never assume a guest is the host from a network error. Only a confirmed “This room is no longer available” calls for a fresh invite.

## How to use it

1. Ask your agent to start a parcheh room.
2. Share the invitation. Keep your personal preview link private.
3. Your collaborator can open the invitation or paste it straight into their coding app and ask to join.

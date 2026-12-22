# parcheh

![parcheh logo with blue and coral paper cutouts](https://raw.githubusercontent.com/lgomezt/parcheh/d73a0aa182c4294cd42d8754ad3ccbf15bef78f6/assets/readme-banner.png)

**Vibe code together, each with your own coding agent.**

Start with a new project or one you already have. Share one link, ask your own agents to make changes, and see each other’s edits and cursors in the same project preview.

## Installation

Already installed? [How updates work](#keeping-parcheh-up-to-date) · [Test Changes history on two Macs](#test-changes-history-on-two-macs).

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

**Codex** — Check `codex plugin marketplace list` and `codex plugin list`. For an existing Git marketplace installation from before 0.5.1, refresh it once with `codex plugin marketplace upgrade parcheh-pilot` and check the installed version. Otherwise run only the missing steps.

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

**Antigravity** — Check `agy plugin list`. Keep an existing installation with automatic updates. For first use or a pre-0.5.1 pilot installation, download `parcheh-antigravity-macos-arm64.zip` from the [official release](https://github.com/lgomezt/parcheh/releases/latest), verify its SHA-256 against the release digest and extract it to a stable user folder. Set `PLUGIN_ROOT` to the extracted `parcheh` directory.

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

For [Copilot in VS Code](https://code.visualstudio.com/docs/agents/reference/mcp-configuration), use `mcpServers.parcheh` in the user's Copilot `mcp-config.json`. Reuse an existing CLI registration if the two share that file. The older Local harness uses `servers.parcheh` in `mcp.json`. For [Cursor or Grok Build](https://docs.grok.com/build/agents-window/mcp), use `mcpServers.parcheh` in the app's personal `mcp.json`. For [Muse Code](https://dev.meta.ai/docs/muse-code/extending), use `mcp_servers.parcheh` in settings and replace `"type": "stdio"` with `"transport": "stdio", "mode": "optional"`. Keep [Muse chat](https://platform.muse.ai/docs) and [Grok Bot](https://docs.grok.com/grok-bot/mcp) separate from local coding sessions. Confirm a local launcher is available before attempting setup.

Replace the placeholder with the absolute launcher path. Preserve other entries. Leave approval settings unchanged.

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

If they sent an invitation, call `join_room` directly. Pass a supplied `tabId` separately. Start and join cover shared reads and completed text edits for this app and membership on this Mac. Do not ask the user to type a permission command. Set `oneTimeVisit` only if requested. Respect a prior opt-out and keep the app’s approval settings unchanged. For ordinary edits omit `editPath` and use `read_room` as needed. When `liveEdits` is true, send the completed requested change once with `publish_changes`. Respect a refusal. Leave unfinished drafts alone. For older clients or reviewed changes use the usual draft tools. If the tool returns `roomUrl`, show that address once in chat and let the helper handle the browser. Only a visible display status confirms the tab is showing the project. For legacy invitations, keep `browserUrl` private and share only `inviteUrl`. If they only requested installation, check relay health below before saying they’re ready. If the check fails, follow recovery and skip the success message.

> You’re all set 🍀 Want to start a room or join one?

### Recover in the same chat

Keep these steps in your tools. Preserve the original request and invitation. Never paste an invitation into a diagnostic, issue or setup link.

- **Marketplace timeout or plugin missing.** Check the app’s installed plugins again. If GitHub works, reuse the verified local checkout above or clone it once. For Codex, register the checkout with `codex plugin marketplace add "$INSTALL_DIR"` if the marketplace is missing, then add the missing plugin. If installed, refresh the app’s tools. Don’t create a second installation.
- **“Could not reach the parcheh relay”, “address lookup failed” or “connection timed out”.** Keep the installation. Check the relay from the user’s Mac, outside a restricted tool network with permission if necessary. From this checkout run `node tools/check-routes.mjs --setup`. Without a checkout or Node, use `curl -fsS --max-time 6 https://parcheh.augi.ca/healthz` and confirm JSON with `ok: true` and `service: "parcheh-relay"`. The Node check retries transient failures once. With curl, retry a timeout once. Never disable certificate checks or change network settings.
- **Relay reachable.** Check `room_status` for an existing session first. If a connection error prevented joining, retry once with the same link. Never start a duplicate room. A health check alone cannot confirm membership.
- **Relay still unreachable.** If tools are present, say “parcheh is installed 🍀 I couldn’t reach the room service from here.” Keep the failure stage and time in the chat for diagnosis. Don’t send the person to another website or ask for another invitation.
- **Already hosting or already joined.** Check local room status and return to the original tab. Use the current room address if the tab is closed. Keep any legacy private preview address on this Mac. If this Mac has no matching membership, preserve the error for diagnosis. Never assume a guest is the host from a network error. Only a confirmed “This room is no longer available” calls for a fresh invite.

### Keeping parcheh up to date

Install the Codex marketplace plugin or the Antigravity Mac kit once. Starting with 0.5.1, parcheh checks for signed runtime updates in the background. Keep working as usual. A running project stays on its current version. The next time the coding app starts parcheh and the previous helper is free, the new version takes over.

As of 0.5.4, updates also include the Mac helper that groups related changes. You can keep your 0.5.1 installer. There’s no update message to type. If a download fails, you can keep using the previous version. Updating keeps your project history, drafts and approval settings in place. The app’s plugin list may still show the original installer version. Changes to app permissions, plugin instructions or the bundled Node executable can still require an installer update.

If you’re testing with an older pilot install, finish the current room first. Use the [installation steps](#install-on-the-mac) once to replace it with the installer that supports updates. A coding app may ask you to reload when the plugin itself changes.

## How to use it

1. Ask your agent to start a room. On an Apple silicon Mac with parcheh 0.5.3 or later, the short address in chat, your browser and **Invite** is the same. Keep the host Mac awake.
2. Send the address privately. An empty room starts with **Anyone with the link**. Guests can edit immediately. An existing project starts with **Only people I invite**. Tell the host agent whom to invite. Admitted editors get the project and its accepted history.
3. Open the link in Chrome. Choose your coding app and send the prepared message. Or click **Copy request**, paste it into your coding chat and send. If you already have the link in chat, ask your agent to join directly.
4. Return to the original tab. Allow local access if asked. You’ll see the project or a blank canvas with everyone’s cursors. If the connection is interrupted, keep the tab open and use **Try again**.

**Returning.** On the same Mac, use the same coding app to continue. A new browser profile or device needs its own connection. For an invite-only room, use the invited email and verify in the coding chat. Email delivery must be configured on the relay. If verification fails, the room stays private.

**Room lifetime.** A link works for up to eight hours. The host can replace it earlier. A relay restart also expires the link. The host can reopen the same saved project with its history and send a new address. Keep older personal preview links private.

**Safari is experimental.** The local connection requires separate certificate setup and trust on each participating Mac. If it’s unavailable, choose **Copy room address** and open that same address in Chrome. Leave browser protections enabled.

## Try a live edit

On Apple silicon Macs, open a fresh chat in each coding app. Ask one agent to start an empty parcheh room. Share the invitation from chat and keep the host Mac awake. Join in the other app and ask it to make a page with a blue button. Ask the first agent to turn it green. Check that both original tabs update. Ask the second agent what changed. It can read the accepted version and any project notes shared with the edit. Private chats and unfinished drafts stay local.

**Approvals.** Approving Start or Join lets this app on this Mac read shared files and history and publish completed text edits for your membership. Your coding app decides when to prompt. Existing settings stay unchanged. To reduce repeat prompts, review the optional preset for [Codex marketplace](https://github.com/lgomezt/parcheh/blob/main/plugins/parcheh/optional-live-edits.toml) or [Antigravity CLI](https://github.com/lgomezt/parcheh/blob/main/plugins/parcheh/optional-live-edits.json). Merge only those entries into the matching registration if you choose. Keep stricter policies. The preset asks at entry and allows only `read_room` and `publish_changes` without repeated approval. Remove the added entries to undo it.

You can ask your agent to review each change or visit just once. Leaving or ending the room clears remembered access. The agent shares completed text changes, keeps unfinished drafts private and stops if a target has changed. Deletions, larger edits, binary files and flagged changes use the ordinary review flow. Private rooms still require verification.

## Test Changes history on two Macs

Use two Apple silicon Macs. One person uses Codex and the other uses Antigravity. Either can host. Use only the sample project below. Keep the host Mac awake and both previews open.

**Before you start**, install parcheh in each coding app if needed. Open fresh chats and start a new room. If you already have the installer with automatic updates, just start working. See [how updates work](#keeping-parcheh-up-to-date).

**1. Codex starts the room.** Send this in the host chat.

> Start an empty parcheh room as Leo. Allow anyone with the invitation to join as an editor. Create one index.html file titled Calculator with a Calculate button that adds 2 + 3 and shows the result. Share the invitation with me.

**2. Antigravity joins.** Send the invitation privately to your partner. They paste it into their chat with this request.

> Join this parcheh room as Mia and open my preview.

Each person clicks **Calculate** and checks for **5**. Each Mac has its own preview address. Share only the invitation. If a preview closes, ask that agent to reopen it.

**3. Mia works independently.** Send the next four messages **one at a time** in Antigravity. Wait for each to finish. Keep the coding agent online.

> Work independently in this parcheh room until I ask to return. Keep my changes on this Mac.

> In index.html, change the calculation to 2 × 3. Save a checkpoint called Multiply.

> Rename the visible heading to Pocket calculator. Save a checkpoint called Rename calculator.

> Add the note “Use the keypad” below the button. Save a checkpoint called Add keypad note.

Mia should see **6** and the note. Leo should still see **5** without the note.

**4. Leo edits the same file.** In Codex, send this while Mia is still working independently.

> On Main, change the heading in index.html to Class calculator. Keep addition. Publish the change as Rename for class.

Leo opens the circular **parcheh** button and selects **Changes history**. Leave it open. Only editors see history.

**5. Mia returns.** Send this in Antigravity.

> Return to live work in this room and share my three saved checkpoints in order.

Leo’s open history should update automatically. Look for Mia’s three saves on a separate version. Related saves may be grouped. Main should still show **Class calculator** and **5**. If there is no overlapping change, independent edits can go straight to Main.

**6. Try Mia’s version, then make it Main.** Leo opens Mia’s newest checkpoint and selects **Join Mia**. Both people should get **6**. In the parcheh menu choose **Make this Main** and confirm. This changes Main for everyone. In **Changes history**, open **Rename for class** and choose **Try this version**. Check for **5**, then choose **Back to Main** and check for **6**.

**Finish.** Ask Mia’s agent to leave, then Leo’s to end the test room. To check the reverse direction, start a new room with Antigravity hosting. If anything differs, record the step, app versions and what each person saw. Keep invitation links, private addresses and chat transcripts out of reports.

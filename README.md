# aca-cli

Command-line interface for [ACA](https://app.aca.io) (Automated Client Acquisition) — push leads into campaigns, triage replies, manage contacts, and run autopilot, all from your terminal.

## Install

```bash
npm install -g @seguelac/aca-cli
```

Requires Node.js 18 or later.

## Quick start

```bash
# 1. Generate a token at app.aca.io → Settings → CLI Tokens
#    (Required for Google sign-in users; recommended for everyone.)
aca login --token aca_<paste-token-here>

# 2. Use it
aca leads search --tag warm --has-email
aca enroll -c <campaignId> --contacts <id1,id2>
aca inbox unread --channel linkedin
```

**Legacy email/password login** is still supported for accounts that have a password set:

```bash
aca login              # prompts for email + password
aca login -e you@example.com -p <password>
```

If your account uses Google sign-in, email/password login won't work — generate a token instead.

Pass `--json` to any command for pipe-friendly output:

```bash
aca campaign leads <campaignId> --stuck --json | jq '.[] | .contact_id'
```

## Commands

### Auth
| Command | What it does |
|---|---|
| `aca login --token <value>` | **Recommended.** Save an API token from app.aca.io. Works for any account (Google, SSO, password). Token is long-lived; revoke at any time in the app. |
| `aca login` | Email + password login (legacy). Auto-refreshing JWT. Doesn't work for Google sign-in users. |
| `aca logout` | Clears the cached session. |
| `aca whoami` | Shows the active auth method (token vs JWT). |

### Organization
| Command | What it does |
|---|---|
| `aca org ls` | Lists all organizations you belong to. |
| `aca org switch <id>` | Sets the active org for subsequent commands. |
| `aca org current` | Shows the active org. |

### Leads → campaign
| Command | What it does |
|---|---|
| `aca leads search [filters]` | Search contacts. Filters: `--query`, `--tag`, `--status`, `--company`, `--has-email`, `--has-linkedin`. |
| `aca leads get <contactId>` | Full contact record. |
| `aca lists ls` | List your lead lists. |
| `aca lists create -n "Name"` | Create a new list. |
| `aca lists add -l <listId> --contacts <ids>` | Bulk-add contacts to a list. |
| `aca lists members -l <listId>` | List members of a list. |
| `aca lists remove -l <listId> --contacts <ids>` | Remove contacts from a list. |
| `aca enroll -c <campaignId> -l <listId>` | Enroll an entire list (or several, comma-separated) as a background job and follow its progress. `--no-wait` returns the job id. |
| `aca enroll -c <campaignId> --contacts <ids>` | Enroll specific contacts (or pipe ids on stdin). Over 2,500 ids runs as a background job. |

### Tables

| Command | What it does |
|---|---|
| `aca tables ls [--limit <n>] [--cursor <cursor>]` | List workspace tables one page at a time. JSON includes `next_cursor`. |
| `aca tables columns ls <tableId>` | List the columns in display order, including hidden columns. |
| `aca tables columns show <tableId> <columnId>` | Read a column's full configuration. |
| `aca tables columns create <tableId> --file <json>` | Create a column with a name, type, and optional configuration. |
| `aca tables columns update <tableId> <columnId> --file <json>` | Patch a column's name, configuration, visibility, width, or position. |

Pass a file path or pipe JSON with `--file -`. For example, create an AI column and update its prompt using the column ID returned by create:

```bash
printf '%s\n' '{"name":"Company summary","type":"ai","config":{"use_case":"content","prompt":"Describe {{Company}} in one sentence."}}' |
  aca tables columns create "$ACA_TABLE_ID" --file - --json

printf '%s\n' '{"config":{"prompt":"Summarize {{Company}} in 20 words."}}' |
  aca tables columns update "$ACA_TABLE_ID" "$ACA_COLUMN_ID" --file - --json
```

A configuration patch preserves omitted fields, including the column's AI mode and model. Set a configuration field to `null` to remove it. The column key and type are set at creation.

### Inbox & replies
| Command | What it does |
|---|---|
| `aca inbox unread` | List unread conversations across all channels. `--channel linkedin\|email\|...` to filter. |
| `aca inbox show <id>` | Show a conversation and its recent messages. |
| `aca inbox list` | List all conversations. Filters: `--channel`, `--status`, `--intent`. |
| `aca reply <id> -m "..."` | Reply to a conversation. Also accepts piped stdin. |
| `aca reply <id> -m "..." --at "2026-12-07 09:00"` | Schedule the reply instead of sending now (local time, or ISO with an offset). Cancelled automatically if the contact replies first; add `--keep-on-reply` to send regardless. |
| `aca scheduled ls` | Pending scheduled replies. `-c <conversationId>` for one thread, `--all` to include sent/cancelled/failed. |
| `aca scheduled cancel <id>` / `aca scheduled reschedule <id> --at "..."` | Cancel or move a pending scheduled reply. |

### Campaigns
| Command | What it does |
|---|---|
| `aca campaign ls` | List sequences. |
| `aca campaign status <id>` | Aggregate progress counts (pending, replied, failed, etc.). |
| `aca campaign leads <id> --stuck` | List stuck leads (status: failed or sender_disconnected). |

### Email sequences
| Command | What it does |
|---|---|
| `aca sequence duplicate <id>` | Copy a sequence (steps, settings, mailbox pool, tracking domain). Always lands as a **draft**. |
| `aca sequence duplicate <id> --with-lists` | ...and attach the same lead lists (auto-enroll + enrollment filter travel with them). |
| `aca sequence duplicate <id> --with-leads` | ...and re-enrol the leads currently in the source. Unsubscribed/bounced leads, and leads already active in another sequence, are skipped and reported. Pages through the source, so a large audience takes a few minutes. |

### Contacts
| Command | What it does |
|---|---|
| `aca contact get <id>` | Full record. |
| `aca contact tag <id> --add tag1,tag2 --remove tag3` | Add/remove tags. |
| `aca contact set-status <id> -s do_not_contact` | Update status. |

### Autopilot
| Command | What it does |
|---|---|
| `aca autopilot ls` | List autopilot configurations. |
| `aca autopilot trigger <conversationId>` | Queue an AI draft. |
| `aca autopilot pause <conversationId> --hours 48` | Pause AI on a conversation. |
| `aca autopilot resume <conversationId>` | Re-enable AI. |

### Social Scheduler
Schedule, approve and track posts on every channel (Instagram, Facebook, TikTok, YouTube, Google Business, Threads, Pinterest and X through your Zernio key; LinkedIn; GHL). `aca posts` is an alias.

| Command | What it does |
|---|---|
| `aca scheduler accounts` | Accounts you can post to, with the ids the other commands take. |
| `aca scheduler ls --status scheduled,failed` | The calendar (default: last 7 days and next 30). `--from`, `--to`, `--platform`. |
| `aca scheduler show <id>` | One post: captions, destinations, errors, stats. |
| `aca scheduler create --accounts <ids> --caption "…" --image <url> --at 2026-11-10T09:00+01:00` | Schedule a post. `--now`, `--draft`, `--for twitter="short version"`, `--video`, `--first-comment`, `--story`. The caption can be piped in. |
| `aca scheduler edit <id> --at <datetime>` | Reschedule or edit until it goes out (same flags; `--accounts` replaces them). |
| `aca scheduler approve <ids…>` | Drafts and agent proposals go out at their time. |
| `aca scheduler publish <id>` / `retry <id>` / `rm <id>` | Publish now, retry a failure, remove. |
| `aca scheduler stats <id> --refresh` | Reach, likes, comments, engagement of a published post. |
| `aca scheduler plan "5 LinkedIn posts next week about X"` | The scheduling agent drafts posts into the best free slots. |
| `aca scheduler connect instagram` | A sign-in link to connect an account through Zernio. |

A post that would fail on a platform (Instagram with no picture, X over 280 characters) is refused with the reason, unless you save it with `--draft`.

### Agent work: memory, slots and tasks
What your own Claude reads before it works for the business, and the work waiting for it. Nothing here calls a model.

| Command | What it does |
|---|---|
| `aca context` | What ACA knows: business, offers, positioning, goal, writing rules, channels, Brand Kit, competitors, recent log, open work. `--json`. |
| `aca context set offers --file offers.md` | Write a section (`business_overview`, `offers`, `positioning`, `current_goal`, `writing_rules`, `channels`, or a custom slug with `--title`). |
| `aca context competitor add clay.com --notes "…"` / `rm <domain>` | Competitors in memory. |
| `aca log ls --kind learning` / `aca log add decision "…"` | The research, learnings and decisions log. |
| `aca formats ls` / `show <id>` | Formats: the prompts and render settings Claude writes posts from. |
| `aca slots ls --json` / `aca slots fill <id> --caption-file post.md --image <url>` | Posts slot autopilots ordered, and filling one into the Scheduler. |
| `aca work` / `aca work next --claim` | The task queue: slots to fill, replies to draft. Claimed tasks are yours for 30 minutes. |
| `aca work done <id> --file result.json` / `skip <id> --reason "…"` / `release <id>` | Finish, skip or hand back a task. |
| `aca media upload a.png b.mp4` | Upload files and print their public URLs. |
| `aca carousel render --file slides.json --theme noir` | Render slides you wrote into branded images. |


#### Run AI table work with a local watcher

Sign in with the native agent CLI before you start the watcher:

```bash
claude auth login
aca work watch --agent claude

codex login
aca work watch --agent codex
```

For Claude Code, use a Claude subscription account and let the native CLI store the login. For Codex, choose to sign in with ChatGPT. ACA checks the native login before it claims work. Provider API keys, gateway settings from the shell, and cloud-provider credentials stay out of these agent processes. ACA still uses its own CLI token for the task queue.

The workspace AI engine must be set to **Your agent** for AI columns, previews, and drafts to reach the watcher. Claude Code uses Sonnet by default. Pass `--model` to select another model your subscription supports. If the native CLI reports a subscription limit, the watcher returns unfinished work to the queue and stops.

For Gemini, install [Google Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli) (`agy`).
Use Google AI Pro or Ultra in the dedicated ACA profile, not a Google Cloud project or Gemini API key:

```bash
aca work gemini-login
aca work gemini-check
aca work watch --agent gemini
```

The login command opens Antigravity so you can sign in. ACA checks the included quota report before
taking work. This runner only takes work submitted by the same signed-in ACA user; scheduled and shared workflow jobs are excluded. The dedicated profile disables extra AI credits and does not inherit API credentials,
MCP tools or workspace files. If Google rejects the login or reports a quota limit while running,
ACA stops and releases unfinished work. It does not fall back to another provider.

### PlusVibe
Run PlusVibe from ACA once it's connected in Settings > Integrations. Every command takes `--connection <id>`, needed only when the organization has several PlusVibe workspaces.

| Command | What it does |
|---|---|
| `aca plusvibe ls` | PlusVibe connections, with reply sync and the last alert. |
| `aca plusvibe campaigns` | Campaigns with leads, sent, replied, positive and bounced. |
| `aca plusvibe create -s <sequenceId>` | Build a campaign from an ACA email sequence (paused). `-n`, `--accounts <ids>`, `--launch`, `--preview`. |
| `aca plusvibe launch <id>` / `pause <id>` / `archive <id>` / `rename <id> -n "…"` | Campaign status and name. |
| `aca plusvibe sync <id>` | Re-send the steps from the ACA sequence the campaign was built from. |
| `aca plusvibe push -c <campaignId> -l <listId>` | Add a lead list (or `--contacts <ids>`) to a campaign, max 1000. `--skip-existing`. |
| `aca plusvibe mailboxes --days 14` | Sending accounts with warmup inbox/spam rates and sending stats. |
| `aca plusvibe warmup on <accountIds>` | Turn warmup on or off. |
| `aca plusvibe add-mailboxes -m <mailboxIds> --warmup` | Send ACA mailboxes' SMTP/IMAP logins to PlusVibe as sending accounts. |

Replies to PlusVibe campaigns land in the ACA inbox; `aca reply` answers them through PlusVibe.

### Config & completion
| Command | What it does |
|---|---|
| `aca config show` | Display current config. |
| `aca config set <key> <value>` | Set a value. Keys: `active_org_id`, `update_check_enabled`. |
| `aca config unset <key>` | Remove a value. |
| `aca completion zsh \| bash \| fish` | Print shell completion script. |

To install completions in zsh:

```bash
aca completion zsh > "${fpath[1]}/_aca"
```

In bash:

```bash
aca completion bash > /usr/local/etc/bash_completion.d/aca
```

In fish:

```bash
aca completion fish > ~/.config/fish/completions/aca.fish
```

## Configuration

The CLI stores files under `~/.aca/`:

- `session.json` — cached auth token (0600 permissions)
- `config.json` — local preferences (active org, update-check setting)
- `update-check.json` — timestamp + cached latest version

To disable the daily update check:

```bash
aca config set update_check_enabled false
```

## Environment variables

| Variable | Purpose |
|---|---|
| `ACA_TOKEN` | Skip `--token` flag. CLI uses this for auth on every command. Useful for CI. |
| `ACA_EMAIL` | Skip the email prompt during legacy `aca login` |
| `ACA_PASSWORD` | Skip the password prompt during legacy `aca login` (use with care in shared shells) |

## Development

```bash
git clone https://github.com/seguelaCedric/aca-cli
cd aca-cli
npm install
npm run dev    # tsc --watch
npm test       # vitest
npm run build  # tsc once
```

Local dev binary:

```bash
node dist/index.js <command>
```

## Release

Bump version in `package.json` + `CHANGELOG.md`, commit, tag, push:

```bash
npm version patch  # or minor / major
git push --follow-tags
```

The `Release` GitHub Actions workflow runs tests and publishes to npm on tags matching `v*.*.*`. Requires `NPM_TOKEN` secret in the repo settings.

## License

MIT — see [LICENSE](LICENSE).

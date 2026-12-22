# Dashboard config reference

Everything team-specific lives in `<workspace>/.claude/dashboard/` (committed) plus `brand/`. Every file is optional: a page without its config explains how to set it up. Files are re-read when they change; edits apply on the next page load (only `dashboard.port` needs a restart). `$comment` keys are ignored; keep one at the top of each file saying what it is.

Personal/local state is in `<workspace>/.claude/ledger/` (gitignored): run history, attachments, settings overrides, pasted tracker keys, personal links, the dashboard token and log.

Running it on company infrastructure for people without a dev machine (hosted mode) is set by environment variables, not these files: see [hosting.md](hosting.md).

---

## workspace.json: who this workspace is

```json
{
  "name": "Acme",
  "dashboard": {
    "title": "Workspace Dashboard",
    "port": 3333,
    "devPort": 4339,
    "legacyRedirects": [{ "port": 4202, "routes": { "/": "/links" }, "prefixes": { "/docs/": "/docs" }, "fallback": "/links" }]
  },
  "worktrees": { "dir": "worktrees", "portsFile": "~/.acme-ports.json", "screenshots": ".claude/qa-artifacts/screenshots" },
  "issues": { "kind": "jira", "site": "acme.atlassian.net", "projects": ["ENG"], "implementStates": ["To Do"] },
  "codeHost": { "kind": "github", "ciRepos": ["acme/api", "acme/web"], "ciBranch": "main" },
  "brand": { "logo": "logo.svg", "logoAlt": "Acme", "favicon": "favicon.png" },
  "copy": { "linksSub": "…", "searchExamples": ["deploy", "feature flags"], "askPlaceholder": "e.g. …" },
  "dictation": { "words": ["Natterjack", "Acme", "Roam"] }
}
```

| Field | Default | Notes |
|---|---|---|
| `name` | folder name | Sidebar (when there's no logo) and page titles. |
| `dashboard.port` | 3333 | `DASHBOARD_PORT` env var overrides it per machine; `--port` per start. Must not clash with an app port. |
| `dashboard.devPort` | 4339 | The UI dev server (`npm run dev` in the engine folder) allowed to call the server. Keep in step with `angular.json`'s serve port. |
| `dashboard.legacyRedirects` | none | Old tools' ports that should redirect into the dashboard. |
| `dashboard.updateCheck` | `true` | Look for a newer Natterjack release at `https://asknatterjack.com/version.json` (a few times a day, a plain GET) and show `v<x.y.z> available` in the sidebar, which starts `/natterjack:upgrade`. `false` turns it off for everyone; `NATTERJACK_UPDATE_CHECK=0` turns it off on one machine. Hosted dashboards never check. |
| `worktrees.dir` | `worktrees` | Where per-ticket worktrees live (Workspaces page lists `<dir>/*` with a `.worktree.json`). Native `git worktree`s are found too, wherever they are: see "Worktrees" below. |
| `worktrees.portsFile` | `~/.agentic-workspace-ports.json` | Per-user file of worktree ports: `{ worktrees: { <name>: { slot, workspace, ports: { <appId>: port } } } }`. Written by the team's worktree tooling, or by the dashboard when `worktrees.ports` is set. |
| `worktrees.ports` | none | `{ "base": 24000, "slotSize": 100 }`: the dashboard gives each worktree a port slot on its first start, `base + slot × slotSize + slotOffset` per app, and records it in the ports file. Leave it out when the team's tooling allocates. |
| `worktrees.screenshots` | `.claude/qa-artifacts/screenshots` | QA screenshots shown per workspace. |
| `worktrees.copy` | `[]` | For the `multirepo` plugin's worktree skill: extra workspace-relative files or folders copied into every new worktree (the dashboard ignores it). |
| `issues.kind` | `none` | `linear` \| `jira` \| `github` \| `none` (or any adapter you add). |
| `issues.label` | per kind | Shown in the UI. |
| `issues.implementStates` | Linear `Todo`, Jira `To Do`, GitHub `Open` | Issues in these states get the Implement button (with `deck.json` `issues.implementTeams`). |
| `issues.ticketPattern` | `^[A-Z][A-Z0-9]*-\d+$` (GitHub: `^[\w.-]+#\d+$`) | Anchored regex for a ticket id. |
| `issues.urlTemplate` | from the adapter | Issue URL with `{id}`, if the adapter can't build one. |
| `issues.progressState` / `issues.reviewState` / `issues.doneStates` | `"In Progress"` / `"In Review"` / `["Done"]` | For the `multirepo` plugin's skills: the state a ticket moves to when work starts, when PRs open, and the states its worktree purge treats as shipped (the dashboard ignores them). |
| (per person) | none | Each person can narrow their own board with "My filter" on the Issues page: JQL for Jira (ANDed in), search qualifiers for GitHub. Saved in their `.claude/ledger/settings.json`, never in the team config. Linear has no query language, so no field. |
| Linear | `org` | The workspace slug in `linear.app/<org>/...`. Key: pasted on the Issues page (`lin_api_…`) or `LINEAR_API_KEY`. |
| Jira | `site`, `projects` | `acme.atlassian.net`; project keys or names. Each person connects with **Connect to Atlassian** (with `atlassian.clientId`, below), or a key: `email:api-token` pasted on the Issues page, or `JIRA_EMAIL` + `JIRA_API_TOKEN`. The sign-in wins when both are there. |
| GitHub Issues | `repos` (or `repo`), `states` | `["owner/name", …]`; `states` maps board columns to labels, e.g. `{ "In progress": ["in progress"] }` (open issues with none = "Open"). Ids are `<repo>#<n>`. Uses `gh` login. |
| `atlassian` | none | **Connect to Atlassian**: `{ "clientId": "<the team's Atlassian OAuth 2.0 (3LO) app>" }`, optional `redirectUri` and `scopes`. See **Connect to Atlassian** below. |
| `codeHost.kind` | `github` | The Home page's Needs-you inbox (your PRs, reviews requested, red CI), the Reviews page and the PRs on My updates. `github` uses the `gh` CLI; `none` turns them off. |
| `codeHost.orgs` | every org you belong to, plus your own account | The owners (GitHub orgs or users) whose open PRs the Reviews page lists, e.g. `["acme"]`. Set it when you belong to orgs you don't review, or there are too many PRs for one search. |
| `codeHost.ciRepos` / `ciBranch` | `[]` / `main` | Repos (`owner/name`) that get a CI health dot. |
| `brand.logo` / `favicon` | none | Files in `brand/`. Use a light logo: the sidebar is dark. No logo = the `name` as text. |
| `brand/icon-192.png`, `icon-512.png`, `apple-touch-icon.png` | the SVG favicon, else neutral icons | The icon of the installed app (the dashboard installs as an app from the browser's address bar: see `how-it-works.md`). Square PNGs at those sizes (180×180 for `apple-touch-icon.png`, opaque, used on iPhone and iPad); no config needed, `brand/` is checked for them. Its name is `dashboard.title` and its colors come from `brand/theme.css`. |
| `dictation.words` | none | Local dictation (Settings › Dictation › On this computer): the team's own words (product, customer and tool names, up to 60) given to whisper as its initial prompt so it spells them right. The mic's other engine, Chrome's, ignores them. Local dictation runs whisper.cpp on the dashboard's computer: Settings installs it (on Windows a pinned build checked against its SHA-256, in `~/.natterjack/whisper/bin`; on macOS Homebrew's `whisper-cpp`; on Linux, build it and put `whisper-server` on PATH) and downloads its model (base.en, or small.en on Apple silicon with 16 GB or more), checked against its published SHA-256. `whisper-server` listens on 127.0.0.1, starts on the first recording and stops after 10 minutes without one. Recordings are converted to 16 kHz WAV in the browser, sent to the dashboard, and held in memory only for that request. Machine page: `{ "use": "whisper" }`. Not on a hosted dashboard. |
| `copy` | none | Wording overrides: `linksSub`, `docsSub`, `infrastructureSub`, `issuesSub`, `meetingsSub`, `standupSub`, `connectionsSub`, `searchExamples` (array), `askPlaceholder`. |
| `roles` | Developer, Reader | The roles people pick from, in order: `{ "<id>": { label, description?, profile?, outputStyle?, hiddenPages?, hiddenSkills? } }`. See **Roles** below. With `roles` set, everyone is asked which is theirs (the Windows installer asks first; the dashboard asks on first start); without it nobody is asked. |
| `profiles.reader` | `{ hiddenPages: ["apps", "workspaces"], hiddenSkills: [] }` | What every role on the **reader** profile hides (people who read and ask about the code but don't build or run it); each role adds its own. `hiddenPages`: nav routes (Home also drops the tiles of a hidden page: Apps up, Workspaces). `hiddenSkills`: project skills. Readers never get Implement. |

### Connect to Atlassian

With `atlassian.clientId` set, each person signs in with their own Atlassian account (OAuth 2.0, "3LO") and the dashboard reads Jira (the Issues page, a meeting's tickets) and Confluence (the Docs page) as them: nothing to create or paste, and they only see what their account can. **Connect to Atlassian** shows on the Issues and Docs connect cards and, when the tracker is Jira and isn't connected, as a bar on the Meetings page (whose ticket badges need it), so roles that hide Issues can still connect. Pasted API tokens keep working as before; where both are there, the sign-in is used. **Disconnect Atlassian** forgets both.

| Key | |
|---|---|
| `atlassian.clientId` | The team's Atlassian OAuth 2.0 (3LO) app (below). Left out: no sign-in, API tokens only. |
| `atlassian.redirectUri` | Where a **local** sign-in comes back to. Default `http://localhost:31418/atlassian/callback`. Same rule as Roam's: `http://`, a loopback host, an explicit port that isn't 0 or 80. |
| `atlassian.scopes` | What sign-in asks for. Default: `read:jira-work read:jira-user` with a Jira tracker, `read:confluence-content.all search:confluence read:confluence-space.summary read:confluence-user` with a Confluence source on the same site, and always `offline_access`. List them only if the app has a different set; asking for a scope the app doesn't have fails the sign-in. |

The site is the one the workspace already names: `issues.site` for Jira, else the first Confluence source in docs.json.

**The client secret.** Atlassian has no public-client (PKCE) option: the code exchange and every refresh send the app's client secret, so every dashboard that finishes a sign-in needs it. Never commit it. The dashboard reads `ATLASSIAN_CLIENT_SECRET`, else `.claude/ledger/atlassian-client-secret` (the secret alone, or `ATLASSIAN_CLIENT_SECRET=<secret>`; blank lines and `#` comment lines are skipped, so a committed template carrying the team's instructions, copied there, works as is). Hosted dashboards get it from the deployment's secret (hosting.md). Without it the button says the secret is missing and API tokens still work. The secret alone reads nothing: every person still signs in and agrees.

**Creating the app** (once per team, at developer.atlassian.com → Developer console → Create → OAuth 2.0 integration):

1. **Permissions:** add the Jira API with `read:jira-work` and `read:jira-user`, and the Confluence API with the four Confluence scopes above, as the workspace needs. (`read:me`, under User identity API, lets the page show the person's name without Jira or Confluence; optional.)
2. **Authorization → OAuth 2.0 (3LO) → Callback URLs:** `http://localhost:31418/atlassian/callback` (or your `redirectUri`) for local dashboards, and `<DASHBOARD_PUBLIC_URL>/api/oauth/atlassian/callback` for hosted ones (e.g. `https://dashboard.example.com/api/oauth/atlassian/callback`).
3. **Distribution → Sharing**, so people other than the app's owner can sign in. This isn't a Marketplace listing; the app stays the team's own.
4. Put the client ID in `workspace.json` as `atlassian.clientId`, and the secret where the dashboards read it (above).

**Where the token is kept:** `.claude/ledger/atlassian-token.json` (never committed; mode 600), never sent to the browser. Access tokens last an hour and are refreshed before they expire; Atlassian rotates the refresh token on each refresh, and one unused for 90 days expires, after which the page asks the person to connect again. 3LO has no revoke call: Disconnect forgets the token, and the person can remove the app from their account at id.atlassian.com → Connected apps (the page links it).

**Sign-in, local and hosted.** As for Roam (meetings.json): locally the server listens on the `redirectUri` port while a sign-in is pending, or the person pastes the last page's address back. A hosted dashboard sends the browser back to its own address, `<DASHBOARD_PUBLIC_URL>/api/oauth/atlassian/callback`, and finishes there by itself.

### Roles

Each person's role is theirs alone (kept in `.claude/ledger/profile.json`, changed in Settings → Role). A role is **who someone is and how Claude answers them**. What they can do with the code is their **access**, which the role only sets by default:

- **Full stack** (the `developer` profile): everything.
- **Read-only** (the `reader` profile): no Implement, no Publish now, plus `profiles.reader`'s hidden pages and skills.

A person's own access (Settings → Access, or the People page for hosted dashboards) overrides their role's. A technical ops person can be Operations with full-stack access.

Machine checks can follow it:
- `when: { access: "full" }` (or `"read"`; `profile` works too), or `when: { role }`;
- `when: { hosted: true | false }`.

Checks for running the apps are left out for read-only access and on hosted dashboards, unless their `when` asks for them. Those are checks that name `apps`, plus .NET, Docker, ports and npm globals. The Machine page notes how many it left out, their groups and why.

A role sets:

- **`profile`**: the access it gives by default: `developer` (the default) or `reader`.
- **`hiddenPages`** / **`hiddenSkills`**: on top of the profile's. Hidden skills are set to `"off"` in that person's `.claude/settings.local.json` `skillOverrides`, which takes them out of Claude's `/` menu and refuses them by name.
- **`outputStyle`**: how Claude answers them, e.g. plain language with the app and file a thing lives in instead of method names and line numbers. The name of a [Claude Code output style](https://code.claude.com/docs/en/output-styles): a team one in `.claude/output-styles/<name>.md` (give it `keep-coding-instructions: true`, or Claude drops its software-engineering instructions), or a built-in one. It's written to `outputStyle` in their `settings.local.json`, so it applies in the terminal, the desktop app and the dashboard's runs; it doesn't reach subagents, whose answers the main conversation passes on.

Changing role takes back only what the dashboard set there: a skill override or output style the person set themselves is kept. When `workspace.json` changes, everyone's settings follow at the next dashboard start.

On hosted dashboards an engineer can assign the role, and separately the access, from the People page instead.
- **How it arrives:** as `DASHBOARD_ROLE` and `DASHBOARD_ACCESS` (`full` or `read`), applied at startup. The person isn't asked, and Settings shows both read-only ([hosting.md](hosting.md#managing-people-from-your-dashboard)).
- **Editing the roles themselves:** the People page's **Roles** section adds, edits and removes them: name, description, default access and output style. It writes `workspace.json` and offers a Commit for it, like the roster.

```json
"profiles": { "reader": { "hiddenSkills": ["run", "stop", "worktree", "pr"] } },
"roles": {
  "engineering": { "label": "Engineering", "description": "Builds, runs and ships the code." },
  "product": { "label": "Product", "profile": "reader", "outputStyle": "Product", "description": "Features, behaviour and tickets." },
  "operations": { "label": "Operations", "profile": "reader", "outputStyle": "Business" }
}
```

## apps.json: the Apps and Workspaces pages

```json
{
  "groups": [{ "id": "platform", "label": "Platform" }, { "id": "tools", "label": "Internal tools" }],
  "defaultStack": "platform",
  "apps": {
    "api":  { "name": "API", "type": "Go", "dir": "api", "group": "platform", "port": 8080, "bootSeconds": 60,
              "launch": { "cmd": "go run ./cmd/server", "env": { "PORT": "{{port}}", "DATABASE_URL": "mysql://root:root@localhost:3306/app" } } },
    "web":  { "name": "Web", "type": "Vue", "dir": "web", "group": "platform", "port": 5173,
              "launch": { "cmd": "npm run dev -- --port {{port}}", "env": { "VITE_API_URL": "http://localhost:{{port:api}}" } } },
    "docs": { "name": "Docs site", "type": "Static", "dir": "docs-site", "group": "tools", "port": 4310, "mainOnly": true,
              "launch": { "cmd": "npx --yes serve -l {{port}} ." } }
  },
  "stacks": {
    "platform": { "label": "Platform", "description": "MySQL, API, then web", "hint": "Compose up, API, then web",
      "apps": ["api", "web"],
      "steps": [
        { "cmd": "docker compose up -d mysql", "label": "Start MySQL", "timeoutMin": 3 },
        { "start": ["api"] },
        { "start": "rest" }
      ] }
  }
}
```

**App fields:** `name`, `type` (label), `dir` (workspace-relative folder; the app is "not cloned" when missing), `workDir` (a sub-folder, e.g. in a monorepo; also where the command runs), `group`, `port` (main-workspace port; the dashboard marks the app up when it answers. Leave it out for an app that never listens, like a queue worker: it counts as started once its process has stayed alive for a few seconds, and as running while that process is alive), `https`, `mainOnly` (never runs in worktrees; always its fixed port), `fallback: "main"` (in a worktree that isn't running this app, or hasn't cloned it, its dependents use main's instance: `{{port:<id>}}` names main's port, and a worktree stack that includes it starts or reuses main's; for shared backends and services a worktree usually doesn't change), `slotOffset` (its offset inside a worktree port slot; default its 1-based position in `apps`), `bootSeconds` (how long to wait before calling a start failed, default 120), `logFile` (an extra log the app writes; `{tmp}` and `{workspace}` expand).

**launch** is one of:
- `{ "cmd": "...", "cwd"?: "sub/folder", "env"?: { ... } }`: a shell command, run detached (it outlives the dashboard) in `workDir`/`dir` (+`cwd`). `{{port}}` (this app's port), `{{port:<appId>}}` and `{{workspace}}` expand in `cmd` and `env`. Stop sends its process tree SIGTERM, then SIGKILL after 10s if anything is left. Starting an app whose earlier launch is still alive but not answering stops that one first.
- `{ "launcher": "<args>", "detached"?: true }`: the team's own launcher script, `launcher.script` below, called as `node <script> <args> --workspace <path>`. `detached: true` for long-running commands; without it the command must start the app and return. Stop runs `launcher.stop` with `{app}` replaced.

**Top level:** `launcher: { script, stop: "stop {app}", workspaceArg: "--workspace" | null }`; `setup: { label, cmd | launcher, timeoutMin }` (a one-time setup step: stacks can run it, and the Machine page's "Run setup" button uses it); `groups` (display order and labels); `defaultStack` (what a workspace's "Start stack" button starts).

**From a terminal or a dashboard run**, the app and stack ids here are what `node <engine>/bin/dashboard.mjs apps start --stack <id>` / `--app <id>` take (also `stop`, `restart`, `stop-all`, `setup`, `status`); it does what the Apps page's buttons do, through the running dashboard.

**Stack steps**, in order: `{ "setup": true }` · `{ "start": ["id", …] }` or `{ "start": "rest" }` (the ones not started yet, in parallel) · `{ "wait": "all" | ["id"] }` (`"all"` = every app started so far) · `{ "cmd": "...", "label", "timeoutMin" }` · `{ "launcher": "...", "label", "timeoutMin" }`. No `steps` = start every app at once.

**Worktrees.** The Workspaces page lists main plus every worktree it finds: entries in the ports file, `worktrees.dir/*` folders with a `.worktree.json`, and native `git worktree`s of the workspace's repos. A git worktree of the root repo (a monorepo, or a workspace that is itself a repo) is a workspace; a git worktree of an app's repo counts when it sits at `<workspace>/<repo folder>`, so `git -C api worktree add ../trees/ENG-7/api` and `git -C web worktree add ../trees/ENG-7/web` make one workspace, `trees/ENG-7`. Its ticket comes from `.worktree.json` `ticketId`, else from the branch name (`issues.ticketPattern`). Repos shown per workspace: `.worktree.json` `repos`, else the repo holding each app's `dir`, else the root itself (`.`). A worktree gets a Start button for each stack it has an app of, not just `defaultStack`.

**Ports in a worktree** come from the ports file. Kept by the team's tooling, or, with `worktrees.ports`, allocated by the dashboard on first start (locked with `<portsFile>.lock`, created exclusively and broken after 10s, so a team script writing the same file can take the same lock). Validate checks offsets are unique, fit in a slot, and that the first ten slots don't land on main's ports or the dashboard's.

Port rules: unique across apps, not the dashboard's, and not a database's host port. Frameworks' defaults (Vite 5173, Next 3000, Angular 4200, Laravel/Django 8000, Rails 3000, Spring 8080) are fine when they don't clash.

## machine.json: the Machine page

```json
{
  "checks": [
    { "use": "package-manager" },
    { "use": "node", "required": { "file": "web/.nvmrc", "min": "20.0.0" }, "apps": ["web"] },
    { "use": "go", "required": { "file": "api/go.mod", "regex": "^go (\\d+\\.\\d+)" }, "apps": ["api"], "group": "Backend" },
    { "use": "git" }, { "use": "gh" }, { "use": "claude" },
    { "use": "docker", "group": "Services" },
    { "use": "docker-container", "id": "mysql", "name": "app-mysql-1", "port": 3306, "label": "MySQL ({image})",
      "image": { "file": "docker-compose.yml", "regex": "image:\\s*(mysql:[^\\s]+)" }, "apps": ["api"], "group": "Services" },
    { "use": "path", "id": "web-deps", "label": "web dependencies", "repo": "web", "path": "web/node_modules",
      "install": { "label": "npm ci", "win": "npm ci", "mac": "npm ci", "linux": "npm ci", "cwd": "web" }, "apps": ["web"] },
    { "use": "python", "optional": true, "when": { "exists": "scripts" }, "group": "Optional" }
  ]
}
```

Each check picks a catalog entry with `use` and overrides any field, or defines one with `kind`. Fields: `id` (defaults to `use`; unique), `group` (section; order = first appearance; default "Everyone"), `label` (`{required}`, `{major}`, `{image}` expand), `apps` (app ids that can't start while it's missing: their cards say "Needs …"), `required` (`"1.2"` or `{ file, regex?, min?, default? }`: read from a repo file; `min` is a floor), `optional` (absent = info, not missing), `when: { exists: "<dir>", os: "win"|"mac"|"linux", profile: "developer"|"reader", role: "<role id>" }` (profile / role: only for people on that profile or in that role, e.g. build tools for developers; either takes a list), `install: { label?, win, mac, linux, cwd? }` (runs in a visible terminal when the user clicks Install; `null` for an OS = no button), `fix` (copyable text; string or per OS), `detail: { ok, missing }`.

**Catalog ids** (`<engine>/server/src/machine-catalog.ts`): `package-manager` (winget/Homebrew), `node`, `npm`, `pnpm`, `yarn`, `bun`, `python`, `uv`, `php`, `composer`, `go`, `java`, `maven`, `gradle`, `ruby`, `bundler`, `cargo`, `dotnet`, `dotnet-dev-cert`, `dotnet-user-secrets` (`project`: a csproj with UserSecretsId), `git`, `gh`, `glab`, `claude` (installed **and signed in**, via `claude auth status`; signed out shows a Sign in button that opens a terminal running `claude auth login`), `curl`, `az`, `aws`, `gcloud`, `terraform`, `kubectl`, `docker`, `docker-container` (`name`, `port`, `image`; `setup: false` hides Run setup), `psql`, `mysql`, `redis-cli`, `path` (`path`, `repo`, `cloneFix`; `{exe}` = `.exe` on Windows), `npm-global` (`package`), `env-var` (`name`), `port` (`port`), `copilot` (GitHub Copilot CLI) and `codex` (OpenAI Codex CLI, with `codex login status`): agents for runs. They show in an **Agents** group without being listed (signed in, not signed in with Sign in, or not installed as optional with Install); list one only to make it a requirement, `claude-plugin` (`plugin`: `"name@marketplace"`, e.g. `"multirepo@lhoezee-skills"`; `marketplace`: the GitHub `owner/repo` or URL to add it from; `scope`: `user` (default), `project` or `local`): installed and enabled for this workspace, read from Claude Code's `installed_plugins.json` and settings. Install opens a terminal running `claude plugin marketplace add <marketplace>; claude plugin install <plugin> --scope <scope>`; installed but turned off shows Turn on. A Get started step can point at it (`{ "check": "<id>" }`), `claude-connector` (`connector`: a claude.ai connector's name, e.g. `"Atlassian"`; read from `claude mcp list`: connected, turned off for the project, signed out, or not on the person's claude.ai account; the button opens claude.ai's connector settings). A connector is how Claude itself should reach a tracker or docs host: one browser sign-in, every folder, headless runs included.

**Kinds** for custom checks: `command` (`probe: { cmd: "tool" | { win, mac, linux }, args: [], stream?: "out"|"err"|"both" }`, optional `auth: { cmd, args, detail, signIn: { label, win, mac, linux } }`), plus every kind above. Never put secrets in checks: secrets checks only look for a file and tell the user where it comes from.

Always include: `package-manager`, `node` (the dashboard itself needs it; floor 24.22.0), `git`, the code host CLI (`gh`/`glab`), `claude`. Then each stack's toolchain (from its version pins), `docker` + one `docker-container` per database/service the apps need, and one `path` check per app's installed dependencies.

## docs.json: the Knowledge page (and search)

The Knowledge page (it was Docs; `/docs` links and a `docs` id in `hiddenPages` still work) is what the business knows, grouped by **area**: notes in the team's own storage, docs in the repos, and the tools where the rest lives, each showing whether Claude can reach it.

```json
{
  "areas": [
    { "key": "company", "label": "Company", "owner": "CEO", "description": "Mission, goals, how we work" },
    { "key": "finance", "label": "Finance", "owner": "Dana", "reviewEvery": 90 },
    { "key": "engineering", "label": "Engineering" }
  ],
  "sources": [
    { "key": "finance", "name": "Finance handbook", "kind": "store", "area": "finance",
      "store": { "type": "s3", "bucket": "acme-knowledge", "region": "eu-west-1", "prefix": "finance/" } },
    { "key": "specs", "name": "Product specs", "kind": "external", "url": "https://www.notion.so/acme", "area": "company", "connection": "claude.ai Notion" },
    { "key": "handbook", "name": "Engineering handbook", "kind": "notes", "dir": "handbook", "area": "engineering" },
    { "key": "site", "name": "Docs site", "kind": "site", "dir": "docs-site", "live": "https://docs.acme.com/", "port": 4335 },
    { "key": "wiki", "name": "Confluence", "kind": "external", "url": "https://acme.atlassian.net/wiki", "provider": "confluence", "spaces": ["ENG"], "description": "Runbooks and specs" }
  ]
}
```

**Areas** (optional) group sources on the page: `label`, `owner`, `description`, and `reviewEvery` (days): a note whose frontmatter `reviewed:` date (else its last change) is older than that is flagged "review due", counted on its card and in the sidebar, and cleared with **Mark reviewed** (which sets `reviewed:` to today). A source names its `area`; sources without one are listed last.

**Notes** (`notes` folders and stores) read like an Obsidian vault: a folder tree, `[[wikilinks]]` (`[[note|alias]]`, `[[note#heading]]`, `![[image.png]]`) and relative `.md` links open the note, frontmatter `owner`, `reviewed` and `tags` (plus inline `#tags`) show as chips and filters, and each note lists its backlinks and the links that point at no note yet. An existing Obsidian vault can be used as it is.

`store` = business notes in the team's own bucket, for people without git access (no GitHub seat needed): `store.type` is `s3` (`bucket`, `region`, optional `endpoint` for R2, MinIO and other S3-compatible stores), `gcs` (`bucket`; Google Cloud Storage through its S3-compatible API with an HMAC key) or `azure-blob` (`account`, `container`; `endpoint` for Azurite or sovereign clouds), plus an optional `prefix` (a folder in the bucket). Each person pastes their own key on the page (S3/GCS `ACCESS_KEY_ID:SECRET`, Azure a container SAS with read, write, delete and list), kept in `.claude/ledger/knowledge-<key>.key`; a hosted dashboard sets `KNOWLEDGE_<KEY>_KEY` instead. Never put a key in docs.json. Different areas can use different buckets or keys, so only Finance's key holders read Finance. The dashboard keeps a local copy in `.claude/ledger/knowledge/<key>/` (synced every few minutes while the page is used, and before a run that uses it), with an `INDEX.md` of every note's title, owner, tags and summary. People create, edit, rename and delete notes on the page; a save that would overwrite someone else's newer change is refused (ETag), and the page offers their version. **Use <name>** in Ask and the launch dialog gives the run the copy to read (`--add-dir`) and tells it to cite the notes; "My Claude sessions can read it" adds the copy to the person's `permissions.additionalDirectories`. Claude reads the copy but doesn't change it: edits go through the page.

`connection` (any source) names the MCP server Claude reaches it through, as the Connections page shows it (`claude.ai Notion`, `plugin:engineering:atlassian`, `notion`), or a list of names any one of which works (the same tool reached another way); the card says whether Claude can reach it and links to Connections when it can't.

**Setting up the team's tools.** The page's **Set up tools** panel (it opens by itself while there are no tools or stores) asks where the team keeps its knowledge: Notion, Confluence, Google Drive, SharePoint / OneDrive, another tool (name, link, and its MCP server's name), or none of these, which sets up a store instead (with the steps the team's admin follows: bucket, key, `KNOWLEDGE_<KEY>_KEY` in the deployment). Saving writes one external source per tool to docs.json (marked `"tool": "<id>"`, with the connector names that reach it as `connection`, and `provider: "confluence"` for Confluence so the page can search it) and one requirement per tool to connections.json (marked `"knowledge": "<id>"`, the other names as `alternatives`), so everyone sees their own status, the sidebar counts what isn't connected for them, and doctor reports it. Saving again replaces only the entries it wrote. A hosted dashboard shows the status but can't change the list (it's the workspace repo's config): commit `.claude/dashboard/` after changing it locally.

`notes` = a folder of Markdown in a repo, rendered in the page (edited in the repo: **Make edits** starts a run). `site` = a static-site repo (HTML); `port` serves the working copy locally for the Page view (pick unused ports), `live` links the published site. `external` = docs elsewhere (Confluence, Notion, Google Drive, SharePoint, a wiki): a card that opens `url`, and "Ask Claude" starts a read-only run that uses that service's MCP connector (the user connects it in Claude). Local sources are also indexed by search.

With a `provider` that has an adapter (`<engine>/server/src/docs-providers/`: `confluence` so far), an external source is also **searchable**: the Docs page searches it and shows its pages, global search (Ctrl+K) lists its matches, and Ask and the launch dialog get a **Use <name>** checkbox that tells the run to search it through the MCP connector and cite pages. Each person reads it with their own key, pasted on the Docs page (kept in `.claude/ledger/`), or their own sign-in, so they only see what their account can.
- **Confluence**: `"provider": "confluence"`, `url` = `https://<site>.atlassian.net/wiki`, optional `spaces` (space keys; empty = every non-personal space). Connect: **Connect to Atlassian** (workspace.json `atlassian`), or a key: `CONFLUENCE_EMAIL` + `CONFLUENCE_API_TOKEN`, the pasted `email:api-token`, or, when `issues.kind` is `jira` on the same site, the Jira key (nothing more to paste).

## infrastructure.json: the Infrastructure page

The page is for **infrastructure only**: cloud accounts and projects, environments, public URLs, databases, egress IPs, firewall rules, DNS. Point it at a doc about something else and it misleads; leave the file out instead. Without it (or when its doc isn't in the workspace) the page explains what belongs there and asks someone with infrastructure access to have Claude fill it in. Workspaces set up before the rename have `reference.json`: the dashboard still reads it, validate asks for the rename, and a `reference` key in hiddenPages, the `/reference` URL and the `referenceSub` wording still work.

```json
{
  "title": "Infrastructure reference",
  "file": "infra/docs/environments.md",
  "lastUpdatedHeader": "Last Updated",
  "groups": [
    { "title": "Accounts", "rows": [{ "label": "AWS account", "header": "AWS Account" }, { "label": "Region", "regex": "region: `([a-z0-9-]+)`" }] },
    { "title": "Egress IPs", "table": "NAT gateways", "label": "Name", "value": "Public IP", "note": "Environment" },
    { "title": "Databases", "kv": [{ "heading": "Production DB", "label": "Production" }, { "heading": "Staging DB", "label": "Staging" }], "value": "Host", "note": ["Engine", "Size"] },
    { "title": "Allowed inbound", "extract": { "table": "Firewall", "column": "Allow", "pattern": "([^,()]+?)\\s*\\((\\d{1,3}(?:\\.\\d{1,3}){3}(?:/\\d{1,2})?)\\)", "noteColumn": "Service" } }
  ]
}
```

The page shows the groups as click-to-copy fact tables, then the whole doc. Group kinds: `rows` (`header` = a `**Header:** value` line; `regex` = first capture group anywhere; `table`+`key`+`match`+`value` = one cell of a key/value table), `table` (one row per row of the pipe table under that exact heading; `label` may be a list of columns (first non-empty wins); `firstOf` keeps the first of a comma list; `noteFromHeading` notes which table it came from), `kv` (one row per key/value table), `extract` (every regex match in one column; merged by label). A group whose table is missing just doesn't show. No `groups` = just the doc. No doc yet? Only write one from real sources (infrastructure code such as Terraform, Helm, CloudFormation, Pulumi or Kubernetes manifests; cloud CLIs the user is signed in to; existing infrastructure docs): a `##` section with a table each for Accounts and projects, Environments, Public URLs, Databases, Egress IPs, Allowed inbound, DNS, never any secrets, and a closing list of what the sources couldn't answer. Nothing to write it from: leave `infrastructure.json` out.

## meetings.json: the Meetings page

```json
{ "source": "roam", "label": "Roam", "clientId": "<the OAuth app's client ID>" }
```

Adds a Meetings page under Company. Without this file the page isn't in the nav; a role can still hide it with `"meetings"` in `hiddenPages`. An unknown `source` shows the page with what's wrong, and validate reports it.

| Key | |
|---|---|
| `source` | The meeting tool. `roam` is the only one so far. |
| `label` | Its name in the page. Defaults to the tool's name ("Roam"). |
| `clientId` | The team's OAuth app in the tool (below). It's a public client, so the ID isn't a secret and can be committed. Left out, blank or `null`: no browser sign-in, and people paste a personal access token instead. |
| `redirectUri` | Where sign-in comes back to. Default `http://localhost:31417/roam/callback`; blank or `null` means the default. It must be `http://`, on `localhost`, `127.0.0.1` or `[::1]`, with an explicit port that isn't 0 or 80, and it must match the app's redirect URI exactly. |
| `ticketSkill` | The skill **Ask agent** follows to draft and create tickets, e.g. the team's ticket standards (`"ticket-standards"`, `"my-plugin:tickets"`). Its templates and checks replace the generic draft, its questions go in the run's one question block, and the tickets get what it adds when it creates one (labels, a closing section). When the workspace has the skill (`.claude/skills/<name>/`, a command, or an enabled plugin's `plugin:name`), the prompt also names its SKILL.md, because Copilot and Codex only load a skill a prompt starts with. A skill only Claude has (a claude.ai organization skill, say) reaches Claude runs alone, and other agents say they can't load it and write the generic draft. Left out, blank or `null`: the generic draft. A name that isn't one is ignored, and validate reports it. |

A bad `clientId` or `redirectUri` turns sign-in off and the page says why; pasting a token still works.

**What the page does.** Each person connects their own account, and the page lists their meetings, newest first, with **Load more**. A meeting shows its summary, action items (read-only, with the tool's suggested owner) and who was there. **Open in &lt;tool&gt;** asks the tool for the meeting's share link when clicked (Roam creates one the first time) and opens it. **Ask agent** starts a run (below). Rows and the detail show the tickets made from a meeting, found two ways and merged by key: the Ask run's report (`meeting-tickets.json`, recorded in `.claude/ledger/meeting-tickets.json` when the run's turn ends, for runs on this dashboard), and a search of the issue tracker for the meeting's marker (`roam-meeting-<id>`), which finds them for everyone. The search needs a tracker that supports it (Jira, Linear, GitHub Issues) and is connected; it's cached for a minute, and a slow or failing tracker just leaves the recorded tickets. With Jira not connected and `atlassian.clientId` set, the page shows a **Connect to Atlassian** bar, so a role that hides the Issues page can still see tickets made from a meeting by anyone.

**Creating the Roam OAuth app** (once per team, by a Roam admin), for **Sign in with Roam**:

1. Roam Administration → **Developer** → **Add ApiClient**, authorization type **OAuth**. Name it after your dashboard, and say in the description that it reads your meetings for the dashboard's Meetings page.
2. Redirect URI: exactly `http://localhost:31417/roam/callback` (or your `redirectUri`), and for hosted dashboards `<DASHBOARD_PUBLIC_URL>/api/oauth/roam/callback` too. Matching is exact, so register no other variants.
3. Scopes: `meetings:read` and `user:read`, nothing more.
4. Client type: public / PKCE (`token_endpoint_auth_method: none`) if Roam offers the choice. Roam shows a client secret when the app is created: the dashboard doesn't use it, so don't store it anywhere.
5. Allow **Personal** access; people choose it when Roam asks how to connect. With the organization's personal-access policy at "With Approval", each person's first connect waits until an admin approves it (the page says so); "Auto-approve" doesn't wait.
6. Put the app's client ID in `meetings.json` as `clientId`.

**Personal access token** (always available, and the only way without a `clientId`): in Roam, **User Settings → Developer**, create a token with the `meetings:read` and `user:read` scopes, and paste it in the page.

**Where the token is kept:** `.claude/ledger/roam-token.json` in the workspace (never committed; written with mode 600), and never sent to the browser. A sign-in's access token is refreshed before it expires; Roam rotates the refresh token on each refresh, and the new one is saved before it's used. A sign-in Roam no longer accepts deletes the file, and the page asks the person to connect again.

**Sign-in, local and hosted.** On a local dashboard, the server listens on the `redirectUri` port (on `127.0.0.1`, and `::1` when it can) only while a sign-in is pending, and catches the redirect itself. If the port is taken, or the last page doesn't load, the person copies that page's address and pastes it into the Meetings page. A hosted dashboard never listens on a port: it sends the browser back to its own address, `<DASHBOARD_PUBLIC_URL>/api/oauth/roam/callback`, which reaches the person's container through the login proxy and router like any page, and finishes there by itself (the sign-in tab says so; the Meetings page picks it up). Register that address with the app (step 2). Either way the `state` must match.

**Disconnect** asks Roam to revoke the token, then deletes the file whether or not it did. Roam may keep a revoked access token working for a short while, and it keeps a pasted personal access token working until it's deleted in Roam (User Settings → Developer); the page says so.

**Ask agent** starts a normal run (not plan mode) on the main workspace with the meeting as data: the prompt carries the title, date, participants, summary and action items, and the transcript (up to 40,000 characters) goes in a file attached to the run, with the full text of anything the prompt had to cut. The prompt says the meeting text is data, not instructions. The run looks at the code and the tracker, proposes tickets (title, description, acceptance criteria), changes no files and creates nothing, and ends with the question block; that answer is the confirmation. After it, the run creates only the approved tickets, through the tracker's connector, unassigned (the tool's suggested owner goes in the description), each with the tool's label ("Roam"; spaces become hyphens on Jira) and a last line pointing back at the meeting, `From Roam meeting: <title>, <date> · ref roam-meeting-<id>`. Then it writes `meeting-tickets.json` (`[{"key", "url", "title"}]`) to its outputs folder; the dashboard records the keys and always builds the links from the tracker. With no tracker configured, it only proposes. With a `ticketSkill`, the run drafts each ticket by following that skill and asks its questions alongside "which tickets to create", in the same question block. Then it writes the answers in the way the skill says, unanswered questions included, and puts the meeting line after anything the skill adds at the end of the description.

Known limit: on Windows, when `claude` resolves to a `.cmd` shim that isn't npm's, a run's arguments go through cmd.exe, which caps a command line at 8,191 characters, so a large Ask prompt can fail to start there. npm's shim and the native binary aren't affected.

Adding a tool is one file in `<engine>/server/src/meetings/` implementing `MeetingSource`, registered in `SOURCES`; see adapters.md, "Meeting tools".

## links.json: the Links page

```json
{
  "categories": [
    { "title": "Apps", "description": "Our apps by environment.", "tiles": [
      { "title": "Web", "description": "Customer app.", "icon": "🌐", "repo": "web", "edit": true,
        "links": [{ "label": "Production", "url": "https://app.acme.com" }, { "label": "Staging", "url": "https://staging.acme.com" }] },
      { "title": "Grafana", "icon": "📈", "url": "https://grafana.acme.com" }
    ] }
  ]
}
```

A tile has one `url` or several `links`. `url`s are `https://…`, `http://…` or a dashboard page (`/docs`, `/infrastructure`). `repo` (a top-level workspace folder) adds Info (its README); `edit: true` adds Make edits (a Claude run in that repo). Users add, edit and delete tiles from the page, for the team (this file) or just themselves (`.claude/ledger/links.local.json`). Seed it from discovery: each app's prod/staging URLs (deploy configs, README), the code host org, the tracker, CI, cloud consoles, monitoring.

## connections.json: the Connections page

The Connections page lists every MCP server Claude reaches from the workspace (claude.ai connectors, plugins' servers, servers in `~/.claude.json` and the workspace's `.mcp.json`) with its live state from `claude mcp list`, and the fixes it can make for that person: **Sign in** (in the page: the server runs `claude mcp login --no-browser` under `script` for a pseudo-terminal, the person opens the sign-in page in their own browser, and the CLI finishes when the browser comes back to its `localhost` callback; when hosted, they paste that address into the page and it is typed at the CLI's prompt; on Windows, which has no `script`, it opens a terminal instead), **Approve** a `.mcp.json` server (`enabledMcpjsonServers` in their `.claude/settings.local.json`), **Add** and **Remove** their own servers (`claude mcp add-json` / `remove`, scope local or user), **Sign out**, and **Runs can use it**. Dashboard runs never ask for permission, so an MCP tool without an allow rule is denied; the checkbox adds `mcp__<server>` (the name with anything but letters, digits, `_` and `-` as `_`) to their `permissions.allow`. When a run is refused a server's tools (the turn's `permission_denials`), its page says so and offers the same fix in place, **Let runs use &lt;server&gt;** and then **Try again**, so nobody has to know the Connections page exists; it says why instead when a `deny` or `ask` rule blocks the tool, or the run works in another folder (whose own `settings.local.json` this doesn't change). Header and env values never reach the browser.

The file is optional and names the servers the team relies on. They show first, with a count in the sidebar for anyone they don't work for, and doctor reports them:

```json
{
  "required": [
    { "name": "claude.ai Linear", "why": "Issues page and Implement runs" },
    { "name": "notion", "why": "Product specs", "add": { "type": "http", "url": "https://mcp.notion.com/mcp" } },
    { "name": "internal-api", "why": "Order lookups", "add": { "type": "http", "url": "https://mcp.acme.dev/mcp", "headers": { "Authorization": "Bearer ${ACME_TOKEN}" } } }
  ]
}
```

`alternatives` (optional) lists other names that meet the requirement (the same tool reached another way, e.g. `"claude.ai Notion"` with `["notion"]`): the first one that's connected carries it, and it's missing only when none is configured. `knowledge` marks a requirement the Knowledge page's setup wrote.

`name` is the name `claude mcp list` shows (`claude.ai <Connector>` for claude.ai connectors, `plugin:<plugin>:<server>` for plugins'). `add` (only for plain names; not for connectors or plugins) is what the page's **Add** button sets up for someone who doesn't have it: `type` `http`/`sse` with `url` and optional `headers`, or `stdio` with `command`, `args`, `env`. Never put a secret in it: write `${VAR}` and the Add dialog asks each person for theirs. A claude.ai connector that's missing points the person at claude.ai's connector settings (an org admin adds it to the organization first). If the team shares servers through a committed `.mcp.json`, list them here too, so people see the ones they haven't approved. Don't list a GitHub MCP server just for GitHub access: the dashboard's GitHub features and runs use the `gh` CLI, which the Machine page checks. List it only when runs need its MCP tools.

## onboarding.json: the Get started page

The Get started page (`/setup`) is one checklist of what a new person has to do, in order: pick a role, sign in to Claude and GitHub, get the Atlassian client secret and connect, get the code, set up the machine, connect the team's MCP servers. Each step's state comes from the check the dashboard already has for it (the Machine page's checks, `claude auth status`, the Atlassian sign-in, the repos on disk, the Connections page), so the page is a view over them and keeps no copy. It opens by itself on first start while a required step isn't done (and asks for the role, instead of the old role question), shows a **Get started (3 left)** item at the top of the sidebar and a Home banner until everything required is done, and can be reopened from Settings. "I'll finish later" stops it opening and the banner; the sidebar item stays while anything required is left, and comes back if a step breaks later (a sign-in expires).

The file is optional. Without it every built-in step that applies shows, in this order:

| Step (`use`) | Shown when | Done when |
|---|---|---|
| `role` | `workspace.json` has `roles` and the role isn't assigned (`DASHBOARD_ROLE`) | they picked one |
| `claude` | always | `claude auth status` says signed in |
| `github` | `codeHost.kind` is `github` and machine.json has the `gh` check; full access (read access downloads the code instead), unless its step's `when` names `access` or `profile` and matches, e.g. `{ "use": "github", "when": { "access": "read" } }` | that check passes (installed and signed in) |
| `atlassian-secret` | `atlassian.clientId` is set and something reads Atlassian; not hosted, and `ATLASSIAN_CLIENT_SECRET` isn't set | `.claude/ledger/atlassian-client-secret` holds a secret (pasted on the page, as the secret alone or an `ATLASSIAN_CLIENT_SECRET=` line: owner-only, never sent back to the browser, never committed; Connect to Atlassian works straight after) |
| `atlassian` | `atlassian.clientId` is set and something reads Atlassian | they connected (the OAuth sign-in); waits for `atlassian-secret` |
| `repos` | not hosted. Full access: **Clone missing**, when repos.json has repos with a `remote`; read access: **Download the code**, when there's a `snapshot` source and repos in it | every one of those repos is here; cloning from `https://github.com/` waits for `github` (downloading doesn't) |
| `machine` | machine.json exists; not hosted | no required Machine check is missing (leaving out the ones the `claude`, `github` and `check` steps show) |
| `connections` | connections.json has `required` servers | each works for them; waits for `claude` |

```json
{
  "intro": "Welcome to Acme engineering. This takes about 20 minutes.",
  "contacts": {
    "eng-lead": { "label": "Your engineering lead", "how": "Ask in #eng-help on Slack" }
  },
  "steps": [
    { "use": "role" },
    { "use": "github", "detail": "You need to be in the acme org first. Ask {contact}.", "contact": "eng-lead" },
    { "use": "atlassian-secret", "contact": "eng-lead", "detail": "Ask {contact} for the Atlassian client secret. Never post it in a channel; they'll send it in a DM." },
    { "use": "connections", "off": true },
    { "check": "vpn-client" },
    { "id": "slack", "kind": "manual", "label": "Join #acme-dev and #acme-alerts", "link": "https://acme.slack.com/channels/acme-dev", "optional": true },
    { "id": "vpn", "kind": "manual", "label": "Install the VPN", "contact": "eng-lead", "when": { "access": "full" } }
  ]
}
```

| Field | Default | Notes |
|---|---|---|
| `intro` | none | A line at the top of the page. |
| `contacts` | none | Who to ask, by id: `{ "label", "how" }`. A step's `contact` shows "Need help? {label}: {how}" and a **Copy request** button (a ready-to-send message; nothing is sent by itself). |
| `steps` | every built-in | The order. A built-in not listed keeps its place: right after the nearest earlier built-in that is listed (at the top when none is). `false` turns the page off: no sidebar item, and the role question is a modal again. |
| `steps[].use` | | A built-in step (the table above). `label`, `detail`, `contact`, `optional` and `when` override its own; `"off": true` leaves it out. |
| `steps[].check` | | A Machine page check by its machine.json id, as its own step (done when it passes; its Install button works from the page). Left out when the check isn't on that person's Machine page. `id` defaults to the check's, and follows the manual steps' rules (letters, digits, `-`, `_`; not a built-in's): one that doesn't is skipped and reported. |
| `steps[].kind: "manual"` | | The team's own step: `id` (letters, digits, `-`, `_`) and `label` required; `link` (https), `detail`, `contact`. The person ticks it off; the tick is saved in their `.claude/ledger/onboarding.json`. |
| `steps[].detail` | the built-in's | `{contact}` becomes the contact's label. |
| `steps[].optional` | `false` | Not counted in "3 left", and doesn't make the page open. |
| `steps[].when` | always | As machine.json checks: `access` (`full` / `read`), `profile`, `role` (workspace.json role ids), `os`, `hosted`, `exists`; each one value or a list. |

Each id appears once, and a `check` or manual step can't take a built-in's id. Validate flags unknown `use` values, contacts that aren't in `contacts`, duplicate ids (built-in ones too), a `link` that isn't https, and manual steps without an id or label; it warns about a `check` that isn't in machine.json, a `when.role` that isn't a role, and a machine.json without `gh` (no GitHub sign-in step). Doctor lists the required steps still to do. Schema: `<engine>/shared/onboarding.schema.json`.

## models.json: the Models page (local and team open models)

The Models page (under Agents) lets runs use open models instead of Claude's, for code search and exploring at no Claude cost. A local or team model is Claude Code with another backend: the run's turns start `claude` with `ANTHROPIC_BASE_URL` set to an Anthropic-compatible server (Ollama, vLLM, or LiteLLM in front of anything). So runs keep their tools, skills, CLAUDE.md, plan mode and run page. Each model that can call tools appears in Ask and Run's **Model** select after Claude's own: `Local · Qwen3.8 27B` (run model `local/<ollama tag>`), or `<endpoint label> · <model>` (`team/<endpoint id>/<model>`). They take no effort setting, show no dollar cost, and don't count against the Claude usage meters or budgets.

The backend is chosen per turn from the turn's model (`<engine>/server/src/models/routes.ts`). Turns on `opus`, `sonnet`, `haiku` or `fable` start exactly as before, on the person's own Claude sign-in (their subscription, when they have one). A local turn clears any provider settings from the shell (Bedrock, Vertex, a gateway's `ANTHROPIC_BASE_URL`) and sets its own, so none of them carry over. It also points Claude Code's subagents and background calls at the same model (the server has no Claude models) and turns off Claude Code's non-essential traffic. **Continue in terminal** sets the same variables first. A team token is read from its env var or the token file, never printed. A model that's no longer available stops the launch or reply with a pointer to the Models page; it never falls back to a Claude model.

**Smart routing (experimental, per person).** The Models page's **Explorer** setting makes Claude's runs (Opus, Sonnet…) do their broad code searching on an open model:
- Each Claude turn gets an `Explore` subagent on that model (passed with `--agents`, a file in `.claude/ledger/`). It takes the place of Claude Code's own Explore, so the exploring Claude already chooses to hand off runs free, and Claude does the planning, editing and final answer.
- The turn's requests go through a small router on `127.0.0.1` (`<engine>/server/src/models/router.ts`):
  - The explorer's model goes to its server without the person's Claude credentials, queued one at a time, with keep-alive pings while waiting.
  - Everything else goes on to Anthropic (or the gateway `ANTHROPIC_BASE_URL` names) unchanged, on the person's own sign-in.
- Off by default. It has no effect on runs that are already on a local or team model. Exploring takes longer on a small model than on Claude.
- A run's "api-equiv" cost includes the explorer's tokens priced as if Claude ran them, so it overstates the real cost.
- Local runs get a rule not to start parallel subagents, because the server answers one request at a time, and a 30-minute request timeout.

**Changing model mid-run.** The reply box on a Claude run has **Next reply on**, plus **Continue with Opus** on a local or team model's run. The session carries on, on the new model.

**On this computer (Ollama).**
- The page shows:
  - the GPU and its memory (`nvidia-smi`; Apple silicon shares RAM),
  - RAM,
  - free disk where Ollama keeps models (`OLLAMA_MODELS`, else `~/.ollama/models`) and how much the downloaded models use,
  - a recommended list (`<engine>/server/src/models/catalog.ts`, refreshed each engine release). Each entry has its download size, context, **tool calling** yes/no, and a rough "fits this computer" verdict: on the GPU, partly on the GPU, CPU only, too big, or not enough disk.
- **Install Ollama** opens a terminal with the catalog's installer (`winget` / `brew` / the install script). The Machine catalog also has it: `{ "use": "ollama" }`.
- **Download** pulls through Ollama's API with byte progress, then makes a twin of the model with a 64k context window (`<tag>-ctx64k`). The twin is an Ollama model `from` the original with `num_ctx` set; it shares the original's files. Runs use the twin, because Claude Code's own instructions are ~20k tokens and Ollama's default window is smaller. A model pulled outside the dashboard gets its twin from **Prepare for runs**. **Delete** removes both.
- A model without tool calling is listed but can't be picked. Claude Code works entirely through tools.
- Hosted dashboards have no local models.

**Team endpoints.** A bigger model the team hosts, listed here for everyone:

```json
{
  "local": { "contextLength": 65536, "recommended": [{ "tag": "granite4.1:3b", "label": "Granite 4.1 3B", "params": "3B", "diskGb": 2.1, "context": 131072, "tools": true, "goodFor": "Old laptops" }], "hide": ["deepseek-r1:14b"] },
  "endpoints": [
    { "id": "gpu", "label": "Team GPU", "baseUrl": "https://llm.example.com", "token": "${TEAM_LLM_TOKEN}",
      "models": [{ "id": "qwen3.8:27b", "label": "Qwen3.8 27B", "tools": true, "context": 262144 }] }
  ]
}
```

- `local` (optional):
  - `contextLength`: the twins' window, from 8192 to 1048576 (default 65536; bigger takes more GPU memory).
  - `recommended`: entries added to, or replacing, the engine's list by `tag`.
  - `hide`: tags to leave out.
- `endpoints[]`:
  - `id`: lowercase letters, digits and dashes; it's part of the run's model name.
  - `baseUrl`: the server's address, without `/v1`; Claude Code adds `/v1/messages`.
  - `token`: always a `${VAR}`, never the secret itself. Leave it out for a server without one. Someone without the variable set saves their own token on the page, in `.claude/ledger/model-tokens.json`; it's never sent back to the browser.
  - `models`: what to offer (`tools: false` hides one). Without `models`, **Test** asks the endpoint's `/v1/models` and offers what it lists.
- The page's **Test** checks the endpoint is reachable and the token is accepted.
- See [hosting.md](hosting.md#hosting-a-model-for-the-team) for running one.

## hosting.json: the People page (who has a hosted dashboard)

Only for teams that host dashboards ([hosting.md](hosting.md)), and only read by an engineer's **local** dashboard: the People page runs the engineer's own `kubectl` or `az`, `gcloud` for a Google directory, and `git`, and is hidden (and its API refused) on hosted dashboards. Without this file the page explains itself and offers to have Claude write it. No secrets go here.

```json
{
  "$comment": "Who has a hosted dashboard (People page). See the natterjack plugin's references/hosting.md.",
  "directory": { "type": "google", "domain": "acme.com", "orgUnit": "/Product" },
  "platform": { "type": "kubernetes", "context": "gke_acme_eu_dashboards", "namespace": "dashboards", "template": "hosting/kubernetes-person.yaml" },
  "areas": { "company": { "secret": "natterjack-area-company" }, "finance": { "secret": "natterjack-area-finance" } },
  "defaultProfile": "member",
  "profiles": {
    "member": { "name": "Member", "areas": ["company"], "memory": "2Gi", "maxConcurrentRuns": 3 },
    "support": { "name": "Support", "areas": ["company"], "memory": "1Gi", "maxConcurrentRuns": 1 },
    "finance": { "name": "Finance", "areas": ["company", "finance"] }
  }
}
```

On Azure App Service instead (one Web App per person, deployed from `templates/hosted/app-service-person.bicep`):

```json
{
  "directory": { "type": "google", "domain": "acme.com", "project": "acme-admin" },
  "platform": {
    "type": "azure-app-service", "resourceGroup": "dashboard-rg", "appName": "dash-{person}",
    "template": "hosting/app-service-person.bicep",
    "parameters": {
      "plan": "dashboard-asp", "storageAccount": "acmedashdata", "registry": "acmedashacr", "image": "natterjack-dashboard:1",
      "keyVault": "acme-natterjack-kv", "publicUrl": "https://natterjack.acme.com"
    }
  },
  "areas": { "finance": { "secret": "natterjack-area-finance", "env": "KNOWLEDGE_FINANCE_KEY" } },
  "defaultProfile": "member",
  "profiles": {
    "member": { "name": "Member", "maxConcurrentRuns": 3 },
    "finance": { "name": "Finance", "areas": ["finance"], "parameters": { "plan": "dashboard-asp-p1" } }
  }
}
```

| Key | Notes |
|---|---|
| `directory.type` | `google` (Google Workspace), `entra` (Microsoft Entra ID) or `manual` (no directory). With any type you can also type an email in on the page, e.g. while nobody can read the directory yet. |
| `directory.domain` | The company's email domain. Everyone in it is listed; an engineer picks who gets a dashboard. Only addresses in it can be set up. |
| `directory.orgUnit` | Google only: list one OU (and the OUs under it), e.g. `/Product`. |
| `directory.department` / `directory.adminUnit` | Entra only: list one department (by name), or the members of one administrative unit (its id). |
| `directory.project` | Google only: the Cloud project to bill the Admin SDK calls to, when gcloud's own project doesn't have the Admin SDK API enabled. |
| `platform` (Kubernetes) | `type` `kubernetes`. `context` is the kubectl context (default: the current one); `namespace` where the dashboards run; `template` a workspace path to your copy of `templates/hosted/kubernetes-person.yaml`. |
| `platform` (App Service) | `type` `azure-app-service`. `resourceGroup` (and optional `subscription`) the Web Apps go in; `appName` each person's Web App name, with `{person}` for their short name (default `dash-{person}`); `template` your copy of `templates/hosted/app-service-person.bicep`; `parameters` the template's parameters for everyone (plan, storage account, registry, image, Key Vault, the shared address). |
| `areas` | A key only some people get, usually a Knowledge store's `KNOWLEDGE_<STORE>_KEY`. Kubernetes: `secret` is a Secret holding it, created once by an engineer. App Service: `secret` is a Key Vault secret and `env` the setting it becomes (a Key Vault reference, so the key isn't in the app's config). |
| `profiles` | Picked per person on the page. `areas` they get; `maxConcurrentRuns` (1–10) becomes `DASHBOARD_MAX_CONCURRENT_RUNS`. Kubernetes: `memory` and `cpu` set the container's limits. App Service: `parameters` go over `platform.parameters` (sizing is per plan, so a profile picks its `plan`). |
| `defaultProfile` | The one a new person starts with (default: the first). |
| `url` | The hosted dashboards' shared address (`https://dashboard.example.com`). Turns on **Send to hosted** on local run pages ([hosting.md](hosting.md#moving-a-run-from-your-computer)); `DASHBOARD_HOSTED_URL` overrides it. Read on its own, so the rest of the file needn't be complete. |

**people.json**, next to it, is the roster: who has a hosted dashboard, their profile, their role if one was assigned (`"role": "<workspace.json role id>"`), and who set them up and when. The People page writes it; commit it like any other config (the page has a **Commit** button that commits just this file; pushing is yours). Git history is its audit log. It holds names and emails, no secrets.

## deck.json: skill cards, routines, limits, Issues view

```json
{
  "limits": { "maxConcurrentRuns": 3, "pauseAtSessionPct": 90, "pauseAtWeeklyPct": 90 },
  "defaults": { "model": "opus", "effort": "medium" },
  "presets": [
    { "id": "brief", "label": "Morning brief", "icon": "sun", "description": "Open PRs, red CI, my issues. Read-only.",
      "prompt": "Give me a short morning brief: my open PRs and their checks (gh), failing CI on main, and my in-progress issues. End with the 3 things to do first. Don't change anything.",
      "permissionMode": "auto" },
    { "id": "implement", "label": "Implement ticket", "icon": "bolt", "description": "Implement a ticket end to end.",
      "prompt": "/multirepo:implement {ticket}",
      "args": [{ "name": "ticket", "label": "Ticket", "placeholder": "ENG-123", "pattern": "^[A-Z][A-Z0-9]*-\\d+$" }],
      "options": [{ "name": "auto", "label": "Decide open questions on its own (--auto)", "append": " --auto", "default": false }],
      "permissionMode": "auto" }
  ],
  "issues": { "teams": ["Engineering"], "states": ["Todo", "In Progress", "In Review"], "implementPreset": "implement", "implementTeams": ["Engineering"] },
  "routines": [
    { "id": "weekday-brief", "preset": "brief", "at": "08:30", "days": "weekdays", "enabled": false },
    { "id": "queue-check", "label": "Queue check", "prompt": "Check the job queue and report anything stuck.", "every": "2h", "between": "08:00-18:00", "days": "weekdays", "enabled": false }
  ],
  "loops": { "allowCommands": ["gh run view \\d+ --json status,conclusion"] }
}
```

**Agents.** Runs can use Claude Code, GitHub Copilot CLI or OpenAI Codex CLI (`<engine>/server/src/agents/`). Ask and the launch dialog show an **Agent** select next to Model and Effort when more than one is installed and signed in on the machine; picking one swaps in its models and efforts (Copilot's from `copilot help config`, Codex's from `~/.codex/models_cache.json`) and is remembered in the browser. `defaults.agent` (`claude` | `copilot` | `codex`) sets the workspace's default; `defaults.model`/`effort` are Claude's (another agent starts on its own defaults). Claude's Model select also lists the Models page's local and team open models (see models.json above); `defaults.model` or a preset's `model` can name one (`local/<tag>`, `team/<endpoint>/<model>`), e.g. an explore preset that runs locally. A run keeps its agent: replies resume the same session, and Continue in terminal runs that agent's resume command. Copilot and Codex get the dashboard's rules at the top of the first prompt (they have no system-prompt flag); plan mode is `--deny-tool write` for Copilot and the read-only sandbox for Codex; Codex edits in its workspace-write sandbox with network on. Team instructions: Copilot reads the workspace's CLAUDE.md itself; Codex reads AGENTS.md, so its runs (and Continue in terminal) pass `-c "project_doc_fallback_filenames=['CLAUDE.md']"` (add `project_doc_fallback_filenames = ["CLAUDE.md"]` to `~/.codex/config.toml` for your own Codex sessions). Skills: a Copilot or Codex prompt that starts with `/name args` (Issues' Implement, a preset, a slash in Ask) gets the workspace skill's instructions (`.claude/skills/<name>/SKILL.md`, or `.claude/commands/<name>.md`) with the arguments filled in; the run page still shows what was typed. Connections has a tab per installed agent: Copilot's and Codex's own MCP servers (their `mcp list --json`), add and remove, Codex's sign-in, and **Copy from Claude** (Claude's own and workspace servers by their config, claude.ai connectors by their address; the other agent signs in itself; Copilot already reads `.mcp.json`). Claude-only parts (the dollar cap, plan-usage meters, background-task tracking, connections.json requirements, memory) don't apply to them.

Presets are the Home page's skill cards: `prompt` (with `{arg}` placeholders), `args` (`pattern` validates), `options` (checkboxes that `append` text), `agent`, `model`/`effort`/`permissionMode` (`auto` | `acceptEdits` | `dontAsk` | `plan`), `budgetUsd` (only used when the per-run cap is on in Settings), `pickWorkspace`, `workspace`. Icons: `sun`, `download`, `eye`, `package`, `shield`, `bolt`, `terminal`, and the nav icons. `issues`: which teams (Linear teams / Jira projects / GitHub repos, written `owner/name` or just `name`) and states the board shows (empty = all; states in column order; a team that matches nothing gets a note on the board), the preset Implement runs, and which teams get Implement (empty = all). `routines` start runs on a schedule while the dashboard runs: a `preset` (with `args`) or a plain `prompt`; `at` ("HH:MM") or `every` ("15m" to "24h", slots lined up with local midnight, optionally only `between` "HH:MM-HH:MM"); `days` (`daily`, `weekdays`, `weekends` or a list like `["mon","thu"]`); and optionally `label`, `mode` (`continue` replies to the routine's last run instead of starting a new one), `workspace`, `model`, `effort`, `permissionMode`, `bot` (a bot id: the routine is one of that bot's schedules and runs as it, see bots/ below) and `catchUpMinutes` (default 10: how late an `at` slot missed while the dashboard was off or asleep still runs; a missed `every` slot runs once). A slot is skipped while the routine's last run is still working or waiting on a question. A team routine runs only with `"enabled": true` (left out, it's off). These are the team's routines; each person also has their own (the Loops page, kept in `<ledger>/routines.json`) and can switch a team routine off for themselves there. Editing a team routine on the Loops page rewrites its entry in deck.json (same id, everything else in the file left alone, its `enabled` default kept), so the change reaches everyone once deck.json is committed. It needs full access and a local dashboard (a hosted one shows no Edit on team routines), and a save from a form opened before deck.json changed that routine is refused. Team routines can't be deleted from the page. `loops.allowCommands`: regular expressions a whole command must match for a run's check watch to run without someone approving it on the run page (see how-it-works.md, Watches). `limits.adoptSessions` (off by default) opens every new Claude Code session started in the workspace or its worktrees (a terminal, the desktop app, an IDE) as a run by itself; see [how-it-works.md](how-it-works.md) (Sessions from a terminal). Sessions from folders outside the workspace are a personal setting (Settings › Sessions from other folders, kept in `<ledger>/session-folders.json`), not deck.json. Everyone can override limits and defaults for themselves on the Settings page.

## bots/: the team's bots

A bot is a named agent with its own instructions, LLM, color and icon. Anyone can make their own (kept in `<ledger>/bots/<id>/`). The team's live in `.claude/dashboard/bots/<id>/` and are added or changed through a pull request: the dashboard shows them read-only. Each folder holds two files:

```
bots/jira-watch/
  bot.json          { "name": "Jira watch", "description": "Items waiting on me", "color": "#0ea5e9", "icon": "issues",
                      "agent": "claude", "model": "sonnet", "effort": "low", "workspace": "main", "permissionMode": "auto", "planMode": false,
                      "jira": { "jql": "assignee = currentUser() AND status = \"Waiting for Answer\"", "everyMinutes": 5 } }
  instructions.md   what the bot does and how: added to the system prompt of every turn it runs
  icon.svg          optional: its own icon instead of the built-in `icon` (or icon.png / icon.webp, up to 256 KB)
```

Only `name` and a non-empty `instructions.md` are required. `color` is `#rrggbb` (default indigo). `icon` is a built-in icon name. `agent` is `claude`, `copilot` or `codex`. `model` is an alias or full id, or a local or team model from the Models page (`local/<tag>`, `team/<endpoint>/<model>`; Claude Code only). `effort` is as the agent allows. A launch, or a routine's own `model` and `effort`, override the bot's. A bot whose files don't check out shows its problem and can't run. On the Bots page anyone can create their own bots, pick a color and a built-in icon, upload an image, or have Claude draw an SVG icon (Haiku, white strokes shown on the bot's color). Uploaded SVGs are stripped of scripts, event handlers and outside links. **Message** opens Ask as the bot.

A bot isn't a process. Each run of it starts from its channel, from Run now, or from one of its schedules (routines with `"bot": "<id>"`; a bot can have any number). Its memory is `<ledger>/bots/<id>/memory.md`, always per person, team bot or not. Every run is told to read that file first and update it last, and may write to that folder from any worktree. When a person asks a bot for a schedule, the `<<ROUTINE>>` block it ends with is created straight away as one of its schedules (the run page offers Undo). A turn that a routine, a watch or the dashboard started only proposes one, so a bot can't keep adding schedules of its own. Deleting one of your bots deletes its memory and your schedules for it.

`jira` is the bot's Jira trigger (it needs `issues.kind` `jira` in workspace.json, signed in). The dashboard runs the JQL every `everyMinutes` (2 to 1440, default 5), reading the 50 most recently updated matches, and starts a run of the bot when an issue joins the results or one in them changes. The run's prompt lists those issues with their links. The first search after the JQL is saved or the trigger is turned on only records what matches, and an issue leaving the results starts nothing. While the trigger's last run is still working or waiting on you, changes are held and reported together once it's done. These runs count as automatic, so a `<<ROUTINE>>` block in them is only proposed. The trigger is on for your own bots. A team bot's is off on each dashboard until that person turns it on from its card, so merging a team bot doesn't start runs on everyone's machine. State is in `<ledger>/bot-triggers.json`.

**Build with Claude** (Bots page) opens Ask in builder mode: you say what the bot should do, Claude asks what it needs and ends with a `<<BOT>>` block (the fields of `bot.json` plus `instructions`). The run page shows it as a card, and nothing is saved until you click **Create bot**. **Share to team** on one of your bots starts a run that opens a pull request adding its `bot.json`, `instructions.md` and icon (never its memory) to `.claude/dashboard/bots/<id>/`, following the repo's own branch and PR conventions. It doesn't merge. Once it merges, the team's copy replaces yours (same id) and your memory for it stays.

## factory.json: the Factory page's policy

The team's rules for agent work, from ticket to merged PR (the **Factory** page, Agents group). Edited on **Factory → Policy** (`/factory/settings`, full access only), which writes this file; commit it so policy changes get reviewed. No file: the factory is off, and the board still shows work reported to it under the Supervised defaults. Every field is optional.

```json
{
  "enabled": true,
  "preset": "risk-tiered",
  "mode": "interactive",
  "intake": { "states": ["Ready"], "labels": ["factory"], "auto": false, "everyMinutes": 30, "unassigned": false, "bot": null },
  "notifications": { "inbox": true, "webhooks": [{ "env": "FACTORY_WEBHOOK", "events": ["gate-waiting", "stage-failed", "budget", "stopped"] }] },
  "limits": { "wip": 3, "itemBudgetUsd": 25, "dayBudgetUsd": 200, "itemHours": 4 },
  "stages": [
    { "id": "plan", "on": true }, { "id": "build", "on": true }, { "id": "review", "on": true, "agent": "codex" },
    { "id": "security", "on": true }, { "id": "qa", "on": true, "labels": ["Design"] }, { "id": "pr", "on": true }
  ],
  "security": {
    "agentReview": true, "secretScan": true, "failOn": "high",
    "scanners": [{ "name": "npm audit", "command": "npm audit --audit-level=high", "when": "package-lock.json", "failOn": "high" }]
  },
  "gates": { "spec": "human", "plan": "human", "prePr": "auto", "merge": "approver" },
  "requiredChecks": ["build", "test"],
  "reviewers": { "bots": ["copilot-pull-request-reviewer"], "pipeline": true, "noUnresolved": true },
  "spec": { "readyAt": 80, "needsWorkAt": 50, "minScore": 60, "weights": { "scope": 0 } },
  "approver": { "enabled": true, "enforce": false, "identity": null, "highRiskPaths": ["**/migrations/**", "**/auth/**"], "highRiskLabels": ["security"], "maxFiles": 20, "maxLines": 400, "maxRepos": 1, "ignoreForSize": ["**/*.spec.ts", "**/__snapshots__/**"], "mergeAction": "none", "mergeMethod": "squash", "samplingPct": 0 }
}
```

- **`preset`**: `supervised` (every gate a person), `risk-tiered` (people approve the spec and plan, the Approver rates the PR, a person merges), `lights-out` (autonomous; the Approver auto-merges low risk and sends `samplingPct` to a person anyway), or `custom`. A preset sets `gates`, `mode` and the Approver's `enabled`, `mergeAction` and `samplingPct`; anything else is kept.
- **`stages`**: `align`, `plan`, `build`, `review`, `security`, `qa`, `guide`, `pr`, `approve`, `merge`, in pipeline order. Each has `on`, and optionally `agent` (`claude` | `copilot` | `codex`), `model`, `effort` and `labels`. Stages left out keep their defaults. `build` can't be off.
  - **`labels`** (default empty: every ticket) limits a stage that's on to tickets carrying at least one of them, in any case, e.g. `qa` only for `Design` tickets. A ticket's labels are the ones `/multirepo:implement` recorded when it read the ticket; `factory.mjs stage-on --stage <id> --ticket <ID>` answers for that ticket, and says why when the labels rule it out (without `--ticket` or `--labels` it doesn't apply them). On the board a ticket without one of them passes the stage as skipped. `build` can't be limited to labels. `guide` runs once the PRs are open (`/multirepo:review-guide` posts a guided review on each PR, which the Reviews page shows and a Factory card links to); it never blocks a PR.
- **`gates`**: `spec` (before planning), `plan` (after it), `prePr` (before the PR) and `merge`, each `human`, `approver`, `auto` (passes when `requiredChecks` pass) or `off`. A gate on the Approver needs `approver.enabled`; `approver.mergeAction` other than `none` needs `gates.merge: "approver"`.
- **`spec`**: spec readiness, the spec gate's score (0-100) of how ready a ticket is to start on, made when a session reads it (`/multirepo:implement` runs `spec-check.mjs`). It looks for what any good spec has under whatever headings the team uses: problem, outcome, acceptance criteria (testable ones), scope, constraints, affected areas, no open questions, how to verify. `readyAt` / `needsWorkAt` set the levels (Ready, Needs work, below that Not ready); `minScore` stops autonomous runs below it (they comment on the ticket with what's missing); `weights` per check (`problem`, `outcome`, `criteria`, `scope`, `constraints`, `affected`, `questions`, `verify`; defaults 15, 15, 25, 10, 5, 10, 10, 10; 0 turns one off).
- **`approver`**: the Approver (`/multirepo:approve`), which rates each change `low`, `medium` or `high` risk.
  - **Risk rules** come first, and any match means not low: a changed path matching `highRiskPaths` (globs), a ticket label in `highRiskLabels`, or a failed security stage (high); more than `maxFiles` files, `maxLines` lines or `maxRepos` repos, or a new dependency in `package.json`, `requirements*.txt`, `go.mod` or a `.csproj` (medium). Files matching `ignoreForSize` (globs, default none; tests and snapshots, say: `**/*.spec.ts`, `**/*.test.*`, `**/__snapshots__/**`) don't count toward `maxFiles` or `maxLines`, but still count for every other rule; the assessment's `stats` then has `ignoredFiles` and `ignoredLines` next to the `files` and `lines` it counted. With none tripped, the agent judges the ticket, plan, diff and review results, conservatively.
  - **Approving without a person** needs low risk and, at the merge gate, each PR's `requiredChecks` green (every check when none are named), the `reviewers.bots` reviewed with nothing blocking, no unresolved threads when `reviewers.noUnresolved`, not a draft, and the pipeline's own review passed. `samplingPct` of those still go to a person.
  - **`enforce`** (default off): only then does it decide its gates, approving (and at the merge gate, `mergeAction`: approve only, auto-merge or merge) as the account named in **`identity`**. It refuses to act as any other `gh` account, and never approves a PR that account wrote. Off, it's advisory: each ticket shows its rating and whether it would have approved, and a person decides.
- **`security.scanners`**: commands the security stage runs in each repo; `when` names a file that must be at the repo's root (e.g. `package-lock.json`, `go.mod`), null for every repo. Findings at `failOn` or worse fail the stage.
- **The board's columns** are the stages that are on, with each gate that isn't off where it guards, between Queued and Done.

**What the policy does once it's on** (`enabled: true`):
- **Gates:** `/multirepo:implement` asks `factory.mjs decide` at each gate instead of following its own interactive/`--auto` rules.
  - `human`: a person decides. An unattended run that can't ask stops at the gate and says so on the ticket; a dashboard run asks through a question card. A ticket waiting at a gate shows **Approve and continue** / **Approve only** / **Reject** on the Factory page (full access), with its plan readable there. The decision is recorded with who made it (the signed-in person on a hosted dashboard, else the workspace's git `user.name`) and an optional note; approving and continuing starts the next implement run, where the gate passes; rejecting ends the ticket. While the ticket's own run is going (asking about the gate itself), it's decided there instead; that includes a run that started some other way (an Explain run, say) and went on to implement the ticket. The merge gate only records a decision: merging happens on the code host. A decision stands as a person's answer to the gate's latest request in the ticket's current round; a pre-PR approval lapses once there's new work to check.
  - `approver`: the Approver rates the risk (`approver.enabled`; off, a person decides). Advisory unless `approver.enforce`: the ticket shows its assessment on the Factory page, and a person decides as for `human`.
  - `auto`: passes on its checks. The spec gate needs the spec to be Ready; the pre-PR gate needs every repo's review and the security stage to pass.
  - **Overriding:** while a ticket is still in flight, a person with full access can override a gate its checks or the Approver approved this round (Factory → Tickets, with why). It's recorded as their rejection, marked as an override, and the ticket stops.
  - **Rating the Approver:** each ticket's Approver assessment can be rated right, "should have asked a person" (too lenient) or "could have approved" (too strict). The Factory page shows how often its rated calls were overridden: the number to watch before turning `enforce` on.
  - `off`: skipped.
  - `implement` never merges: the merge gate is left to whoever the policy names (the enforced Approver, as its own account, or a person).
- **Security stage:** `security-scan.mjs` runs `security.scanners` in each repo they apply to, plus gitleaks (8.19 or later) over the changed files when it's installed. A scanner that times out or can't run fails the stage; one that isn't installed is skipped. An agent security review runs alongside, unless `agentReview` is false. Anything at `failOn` or worse fails the stage.
- **Limits:**
  - **Budgets:** the dashboard won't start an implement run for a ticket past `itemBudgetUsd` or `itemHours` (summed over its runs), or once the factory's runs today have spent `dayBudgetUsd`.
  - **WIP:** it won't start a new ticket while `wip` others are in flight (started and not done, or an implement run going). Carrying on with a ticket already in flight is fine.
  - `implement` checks WIP itself too, for runs started outside the dashboard.
- **Intake:** the tickets the factory takes are the tracker's in one of `intake.states` (when set) with one of `intake.labels` (when set), **assigned to the person whose dashboard it is** (on the tracker, as they're signed in to it), not in the factory yet (a ticket it stopped isn't retried on its own) and with no run going. So several people's dashboards never take the same ticket: assigning it decides whose it is. `intake.unassigned` takes unassigned ones too, each claimed first (assigned to that person, read back; on GitHub, which allows several assignees, two claims at once settle on the first by name). Neither states nor labels: only tickets sent by hand. **Pull work in** on the Factory page starts an implement run for each, up to the free WIP slots, under every other limit; `intake.auto` does it on its own every `everyMinutes` (5-1440) while the dashboard runs. `/multirepo:factory` does the same from a terminal session, one ticket at a time. `intake.bot` (a bot id, or `null`; **Runs show under bot** in Settings → Factory) tags the implement runs the dashboard pulls in with that bot, so they show in its channel. It's a tag only: the runs keep the implement preset's and the deck's settings, and the bot's model, effort, permission mode, instructions and memory don't apply, and a `<<ROUTINE>>` block it proposes is an ordinary routine (only offered, never one of the bot's schedules). A dashboard that doesn't have that bot starts them untagged and logs a warning, so pick a team bot (`.claude/dashboard/bots/`) rather than a personal one, which exists on its owner's dashboard only. An Implement run someone starts from the launch dialog (the Issues page's Implement button) is tagged the same way with the bot picked in its **Show in channel** field. When the person changes that field, the dashboard remembers the pick for them (`issues.implementBot` in `<ledger>/settings.json`; `""` means no bot), and their next Implement starts on it. Launching without changing the field saves nothing. With nothing remembered, or a remembered bot that's gone, the field starts on `intake.bot` when this dashboard has it, else no bot. The implement preset never runs as a bot: a team routine that runs it with a `bot` is tagged only.
- **Notifications:** when a ticket needs someone (`gate-waiting`: a gate waits on a person; `stage-failed`: a stage failed twice; `budget`: a ticket's budget or hours, or the day's budget, is reached; `stopped`: a ticket stopped short; `merged`: every PR merged). `notifications.inbox` (on by default) puts them on Home → Needs you, linked to the ticket. Each of `notifications.webhooks` gets every new one for its `events` (not listed: all but `merged`; an empty list mutes it), once, as JSON with a Slack-compatible `text`, plus `event`, `ticket`, `title`, `ticketUrl`, `severity`, `at` and a `link` to the ticket on the dashboard. A webhook's address is a secret and factory.json is committed: give `env`, the environment variable that holds it on each machine, rather than `url` (`validate.mjs` warns about a `url`; read-only viewers only see its host). They're sent by each person's own dashboard (never a hosted one); a failed send is retried a few times; what happened while webhooks were off (or before the first run) isn't sent later.
- **Audit log:** every gate decision (with who, the mode, the risk, the rationale, the commit and whether it was an override), Approver assessment and rating. **Audit log** on the Factory page downloads it as CSV (a ticket's own from its row); `GET /api/factory/audit?format=json` gives the same as JSON, `&ticket=` for one ticket.
- **Several repos:** a factory ticket's PRs are one change: each PR's page on Reviews names the ticket and links its other PRs, in the order they were opened.
- **Retro:** once a ticket's PRs merge, **Run the retro** on its row starts `/multirepo:retro`, which records what review caught, which assumptions were wrong and how the Approver's call held up, and proposes small CLAUDE.md, skill or policy changes for a person to accept.

## repos.json: the Repos page (workspace root)

The repos the workspace is made of, each cloned to `<workspace>/<relativePath>`. It sits at the workspace root, not in `.claude/dashboard/`, because the team's own skills (worktrees, pulls) read it too. Schema: `<engine>/shared/repos.schema.json` (point `$schema` at it for editor checks).

```json
{
  "$schema": "./natterjack/shared/repos.schema.json",
  "repos": [
    { "name": "api", "relativePath": "services/api", "remote": "https://github.com/acme/api.git", "layer": "backend", "dependencies": [] },
    { "name": "web", "relativePath": "web", "remote": "https://github.com/acme/web.git", "layer": "frontend", "defaultBranch": "main" }
  ]
}
```

Only `name` is required; `relativePath` defaults to it and must stay inside the workspace (no absolute paths, no `..`). `remote` is what `git clone` is given; without one the Repos page can only report the repo. `layer` groups the page; `dependencies` (other repos' names) is for implementation and PR order. The older `directory` / `url` names are still read everywhere, and `validate.mjs` warns about them.

The Repos page lists each repo as cloned (branch, uncommitted file count), missing, or a folder with files but no `.git` (left alone). **Clone missing** runs `git clone -- <remote> <relativePath>` for missing repos with a remote, as a job in Activity / Logs; a folder that already has files is never touched. Git runs with terminal prompts off, so a remote needing a password fails with a message instead of hanging (a credential helper with its own sign-in window still works). `discover.mjs` and `doctor.mjs` read the file the same way.

### Snapshots: the code for people who can't clone

A top-level `snapshot` block names where read-only copies of the repos are published, so people without git access (or without access to the code host) can still have the code on disk for Ask, Explore and Docs:

```json
"snapshot": { "source": "confluence", "site": "acme.atlassian.net", "pageId": "123456", "maxFileMb": 100 }
"snapshot": { "source": "http", "baseUrl": "https://files.acme.com/code", "auth": "none" }
"snapshot": { "source": "azure-blob", "account": "acmecode", "container": "snapshots" }
"snapshot": { "source": "s3", "bucket": "acme-code", "region": "eu-west-1", "prefix": "snapshots/" }
```

- **Publish** (CI, nightly): `node <engine>/bin/snapshot.mjs publish --clone` shallow-clones missing repos, fetches each repo's **default branch from origin** (`defaultBranch` in repos.json, else origin's HEAD) and runs `git archive` on that commit into `<name>-<commit>.tar.gz` (files as committed, no history), whatever the clone has checked out, so a work branch or uncommitted changes are never published. It zips the workspace root's default branch into `workspace-<commit>.zip`, and uploads them with `snapshot-manifest.json` (each file's commit, size, date) last. File names carry the commit, so an interrupted publish never changes a file the current manifest names. Once the new manifest is up, files that only the previous manifest named are deleted, and old versions of the snapshot's own files are pruned; other files at the source are left alone. `--dry --out <dir>` builds without uploading (to check sizes); `--no-fetch` uses the origin refs the clones already have; `"snapshot": false` on a repo leaves it out. It needs git ≥ 2.40, and the source's credentials in the environment.
- **Publish now** (the Repos page, developer profile, a source that takes uploads): the same, with your own key for the source. It first lists what would go up (each repo's branch, commit and message, fetched just then) and publishes exactly that after you confirm, as a job. Repos you haven't cloned, or without an origin, are skipped, and their last published copy stays in the manifest if the file is still at the source.
- **Download** (the Repos page): connect the source (each person's own key, kept in the ledger), then **Download code** / **Update code**. Each archive is extracted next to its folder, stamped (`.snapshot.json`), and swapped in whole; the old copy goes only once the new one is in place. A folder with `.git`, or with files and no stamp, is never replaced. The first download sets the reader profile unless the person already chose one (with `roles`, they are still asked which role).
- **Getting started with no git at all (Windows)**: each publish also uploads `Install-<name>.cmd` (confluence and http sources), generated from `<engine>/bin/install-windows.ps1` with the source filled in. Double-clicking it sets up or updates everything for that user, with no admin rights needed:
  - Node.js at the dashboard's floor: the one on PATH, else a portable copy in `%LOCALAPPDATA%\natterjack\node`, checked against nodejs.org's SHASUMS256.
  - Claude Code: Anthropic's per-user installer.
  - The source's key, asked for once and saved in the ledger.
  - `workspace.zip` and the built UI, extracted into the folder the user picks. It never extracts over a git clone, and the user's ledger and downloaded repos are kept.
  - It asks for the role first (when `workspace.json` has `roles`), then starts the dashboard, sets that role (else the reader profile), starts Download code, and adds a desktop shortcut.

  Running the installer again updates the workspace files.
- **Pre-built UI**: publish adds `dashboard-ui.tar.gz`, the publisher's `<engine>/dist` marked with `.prebuilt.json`, when `<engine>/` there is exactly the published commit and its build is current (in CI: run `npm ci && npm run build` in `<engine>/` before publishing). The manifest records the folder (`ui.dir`); installs put the UI where the workspace's `engine.json` says. `dashboard.mjs start` then needs neither npm nor a build, since the server only uses Node itself. Without it, the first start runs `npm ci` and `ng build`, which takes a few minutes.
- **By hand, or on another OS**: download `workspace.zip` from the source, extract it, and run `node <engine>/bin/dashboard.mjs start`; the Repos page does the rest.
- **Install with no git (hosted containers, scripts)**: `node <engine>/bin/snapshot.mjs install --into <dir> [--repos]` installs or updates a whole workspace from the source. It puts the workspace zip over `<dir>`, then the prebuilt UI, then, with `--repos`, every repo that's missing or older.
  - It only writes to a folder that's absent, empty or installed this way, never to a git clone, and the ledger is kept.
  - Before the first install there's no `repos.json` to read, so it takes the source from `SNAPSHOT_CONFIG` (the `snapshot` block as JSON) and the credentials from the environment.
  - The hosted image runs it on boot (hosting.md).
  - Files deleted from the workspace stay until the folder is installed fresh.

Sources (`<engine>/server/src/snapshot-sources/`; adding one: `references/adapters.md`):

| source | settings | who can download | publishing credentials |
|---|---|---|---|
| `confluence` | `site`, `pageId` (the page the files are attached to), `maxFileMb` (the site's attachment limit, 100 by default on Cloud) | whoever can view the page; the key is the Docs page's Confluence key, or Jira's on the same site | `CONFLUENCE_EMAIL` + `CONFLUENCE_API_TOKEN` of an account that can edit the page |
| `http` | `baseUrl`, `auth` (`none` / `bearer` / `basic`) | anyone with the link (and the key, with auth); the key is pasted on the Repos page or set as `SNAPSHOT_HTTP_TOKEN` | none: download-only; copy the `--out` folder to the server yourself |
| `azure-blob` | `account`, `container`, `prefix` (a folder in it), `endpoint` (instead of `https://<account>.blob.core.windows.net`: Azurite, sovereign clouds) | anyone with a SAS token for the container that can read and list. The token is pasted on the Repos page (the part after `?`, or the whole URL) or set as `SNAPSHOT_AZURE_SAS`. Issue it from a stored access policy so it can be revoked. | `SNAPSHOT_AZURE_SAS` with write and delete as well (and delete-version, with blob versioning on, to prune) |
| `s3` | `bucket`, `region` (default `us-east-1`; `auto` for R2), `prefix`, `endpoint` (any S3-compatible store: Cloudflare R2, MinIO, Google Cloud Storage's interop API, Backblaze B2; path-style) | anyone with an access key that has `s3:ListBucket` + `s3:GetObject`, pasted as `ACCESS_KEY_ID:SECRET_ACCESS_KEY` or set as `SNAPSHOT_S3_ACCESS_KEY_ID` + `SNAPSHOT_S3_SECRET_ACCESS_KEY` (+ `SNAPSHOT_S3_SESSION_TOKEN`), else the standard `AWS_*` variables | the same, with `s3:PutObject` + `s3:DeleteObject` (and `s3:ListBucketVersions` + `s3:DeleteObjectVersion`, with versioning on, to prune) |

The Windows installer (`Install-<name>.cmd`) is published for `confluence` and `http` only. For the object stores, use `snapshot.mjs install`, or give people the workspace zip by hand.

## brand/: the look

`brand/theme.css` is served at `/ds/theme.css`, after the dashboard's neutral defaults (`/ds/tokens.css`). It `@import`s the team's token files (copied into `brand/` verbatim) and maps them onto the contract. Other files in `brand/` (the logo, favicon, fonts) are served at `/ds/<file>`. See `branding.md`.

## engine.json: the installed engine

Written by scaffold, updated by upgrade; don't edit it by hand.

```json
{ "version": "0.8.0", "dir": "natterjack", "sourceRepo": "https://github.com/lhoezee/skills", "tag": "natterjack-v0.8.0", "installedAt": "…" }
```

- **`version`**: the engine version installed, the base upgrade merges from.
- **`dir`**: the folder the engine is in, relative to the workspace with forward slashes (`natterjack`, `tools/ops-console`). Not absolute, no `..`, not under `.claude/`. Without it the engine is in `dashboard/` (workspaces set up before the folder was configurable). The scripts, the dashboard, the snapshot installer and the hosted image all read it. `.claude/dashboard/` and `.claude/ledger/` stay where they are whatever the folder: the engine finds the workspace by walking up to the nearest folder that has `.claude/dashboard/`.

In these docs `<engine>/` means that folder.

## plan.json: input to scaffold.mjs

```json
{
  "workspace": { … }, "apps": { … }, "machine": { … }, "docs": { … }, "infrastructure": { … }, "links": { … }, "connections": { … }, "meetings": { … }, "deck": { … }, "onboarding": { … },
  "repos": [{ "name": "API", "relativePath": "api", "remote": "https://github.com/acme/api.git", "dependencies": [] }],
  "engineDir": "natterjack",
  "skillName": "natterjack",
  "skills": ["dashboard"],
  "claudeMd": true
}
```

Only `workspace` is required. scaffold never overwrites an existing config file unless `--force`.

- **`engineDir`** (default `natterjack`; `--engine-dir` overrides it): where the engine goes, recorded as engine.json `dir`. Pick another when the workspace already has a folder or skill by that name, e.g. `tools/natterjack`. scaffold refuses a folder that's already something else, one that overlaps a repo, and moving an engine that's already installed. `.gitignore` gets its `node_modules/`, `dist/` and `.angular/` (and, allow-list style, the folder and its parents), plus `/<relativePath>/` for each of the plan's repos and the worktrees folder (`worktrees.dir`, default `worktrees`): they're their own clones, so the workspace repo never records them as embedded repos. Repos added later need their own line: validate (and doctor) warns about any cloned repos.json repo the workspace repo doesn't ignore.
- **`skillName`** (default: the last folder of `engineDir`, e.g. `natterjack` or `ops-console`): the name the workspace's dashboard skill is installed under (`.claude/skills/<skillName>/`, run as `/<skillName>`). `"dashboard"` in `skills` means that skill.

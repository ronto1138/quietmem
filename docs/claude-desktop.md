# quietmem for Claude Desktop users

[Español](claude-desktop.es.md)

This guide is for people who talk to Claude in the **Claude Desktop app** (or claude.ai) and do not use
Claude Code. By the end, Claude in Desktop will be able to:

- start each conversation knowing today's date and your standing notes (`get_context`);
- look up what you discussed in earlier conversations (`search_memory`, `recall_memory`);
- save the decisions and facts worth keeping (`save_memory`), so the next conversation can find them.

Everything stays on your computer: the database, the embedding model and your conversations. No API keys.

**Why it needs setting up:** Desktop keeps your conversations in the cloud and has no hooks, so nothing is
remembered by itself. quietmem gives Claude tools to ask for memory, and an importer for your past chats.

It takes about 20 minutes. You will paste commands into a terminal: **Terminal** on macOS, **PowerShell**
on Windows.

---

## 1. Install the three requirements

| What | Why | Where |
|---|---|---|
| **Node.js 20 or newer** | runs quietmem | https://nodejs.org (the LTS installer) |
| **Docker Desktop** | runs the database (Postgres with pgvector) | https://www.docker.com/products/docker-desktop |
| **Ollama** | turns text into vectors, locally | https://ollama.com |

Open Docker Desktop and Ollama once after installing them, so they are running. Then check:

```bash
node --version      # v20 or higher
docker --version
ollama --version
```

## 2. Install quietmem and the embedding model

```bash
npm install -g quietmem
ollama pull nomic-embed-text:v1.5
```

## 3. Start the database

Pick a password. It only protects a database that listens on your own machine (`127.0.0.1`), but use a
random one anyway.

**macOS / Linux:**

```bash
cd "$(npm root -g)/quietmem"
export QUIETMEM_DB_PASSWORD="$(openssl rand -hex 16)"
docker compose up -d
export QUIETMEM_DATABASE_URL="postgresql://quietmem:${QUIETMEM_DB_PASSWORD}@localhost:5433/quietmem"
echo "$QUIETMEM_DATABASE_URL"   # copy this line somewhere safe: you need it in step 5
```

**Windows (PowerShell):**

```powershell
cd "$(npm root -g)\quietmem"
$pw = -join ((48..57) + (97..102) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
$env:QUIETMEM_DB_PASSWORD = $pw
docker compose up -d
$env:QUIETMEM_DATABASE_URL = "postgresql://quietmem:" + $pw + "@localhost:5433/quietmem"
$env:QUIETMEM_DATABASE_URL   # copy this line somewhere safe: you need it in step 5
```

The database restarts by itself with Docker. If you open a new terminal later, set
`QUIETMEM_DATABASE_URL` again before running `quietmem` commands (or add it to your shell profile).

## 4. Set quietmem up

In the same terminal:

```bash
quietmem setup
quietmem doctor
```

`setup` creates `~/.quietmem/config.json`, the tables and an (empty) index. `doctor` should show every
line as `ok`. If the database line fails, Docker is not running or the URL is wrong; if the embedder line
fails, Ollama is not running.

## 5. Connect it to Claude Desktop

1. Open `claude_desktop_config.json` in a text editor. Create it if it does not exist:
   - **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
   - **Windows:** `%APPDATA%\Claude\claude_desktop_config.json` (paste that path in the File Explorer
     address bar). This holds for the Microsoft Store version too.

   Older versions of Desktop also open it from **Settings → Developer → Edit Config**.
2. Add a `quietmem` entry under `mcpServers` (keep anything else already there). Paste the URL from step 3.

**macOS / Linux:**

```json
{
  "mcpServers": {
    "quietmem": {
      "command": "quietmem",
      "args": ["mcp"],
      "env": {
        "QUIETMEM_DATABASE_URL": "postgresql://quietmem:CHANGE_ME@localhost:5433/quietmem",
        "QUIETMEM_PROJECT": "desktop"
      }
    }
  }
}
```

If Desktop says it cannot find `quietmem`, use the full path that `which quietmem` prints as `command`.

**Windows:** Desktop does not run npm's `.cmd` shims, so call Node directly. `npm root -g` prints the
folder (usually `C:\Users\<you>\AppData\Roaming\npm\node_modules`). Backslashes are doubled in JSON, or
use forward slashes:

```json
{
  "mcpServers": {
    "quietmem": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Users/<you>/AppData/Roaming/npm/node_modules/quietmem/bin/quietmem.js", "mcp"],
      "env": {
        "QUIETMEM_DATABASE_URL": "postgresql://quietmem:CHANGE_ME@localhost:5433/quietmem",
        "QUIETMEM_PROJECT": "desktop"
      }
    }
  }
}
```

3. **Quit Claude Desktop completely** and open it again. Closing the window is not enough: on macOS use
   Claude → Quit (⌘Q); on Windows right-click the Claude icon in the system tray → Quit.
4. Check it loaded: **Settings → Plugins** should list `quietmem` under *Local MCP servers*, with its four
   tools: `get_context`, `recall_memory`, `search_memory` and `save_memory` (older versions show it in
   **Settings → Developer**).

If it is missing or shows an error, the usual causes are a JSON typo (a missing comma or quote), a wrong
path in `args`, a typo in the URL, or Docker not running. To check the JSON:
`node -e "JSON.parse(require('fs').readFileSync(process.argv[1], 'utf8'))" <path to the file>` prints
nothing when it is valid.

`QUIETMEM_PROJECT` is the label your Desktop notes get. Use one label for Desktop, or one per Desktop
Project if you want them apart (see step 8).

**A note on the password:** Desktop does not read your shell profile, so the database URL lives in
`claude_desktop_config.json`. Don't share that file. The database only accepts connections from your
own computer.

## 6. Tell Claude to use it

Claude calls tools when it is told to. Go to **Settings → Your Claude → Instructions** (older versions:
**Settings → Profile**, personal preferences), add this and click **Save changes**:

> At the start of every conversation, call quietmem get_context. When I refer to something from an
> earlier conversation, use search_memory. When we decide something worth keeping, and before we finish,
> save it with save_memory as a short summary that makes sense on its own.

If you only want memory in some work, put the same text in the instructions of a **Desktop Project**
instead.

The first time Claude calls each tool, Desktop asks for permission. Choose **Always allow**.

**Use the chat, not the Code view.** Desktop has two views, switched with the icons at the top left: the
chat (speech bubble) and **Code** (`</>`). The Code view is Claude Code: it shows an *Environment* panel
and *Choose folder…*, and it does not use this setup (see the end of this guide).

## 7. Bring in your past conversations (optional, recommended)

Your earlier chats are only in the cloud. To make them searchable:

1. claude.ai (or Desktop) → **Settings → Privacy → Export data**. You get an email with a link to a `.zip`.
2. Unzip it. Inside there is a `conversations.json`.
3. In a terminal, with `QUIETMEM_DATABASE_URL` set as in step 3:

```bash
quietmem import claude-ai ~/Downloads/your-export-folder
quietmem tf
```

`import` turns each conversation into a file under `~/.quietmem/imports/claude-ai/` and indexes it.
`tf` refreshes the word statistics that recall uses to decide what is relevant. Run both again whenever you
download a newer export: only what changed is indexed.

Imported conversations are labeled `claude-ai`. To keep them under the same label as your Desktop notes
(simpler for privacy, step 8), set it in `~/.quietmem/config.json` **before the first import**:

```json
"import": { "claudeAi": { "project": "desktop" } }
```

## 8. Privacy

In `~/.quietmem/config.json`:

- `recall.private`: labels that are only recalled in a conversation with that same label. If your
  Desktop chats are personal and you also use quietmem elsewhere (Cursor, Claude Code), add `"desktop"`
  here. If your imports kept the `claude-ai` label, note that a private `claude-ai` is not visible from
  Desktop either (its label is `desktop`): that is why step 7 suggests one label for both.
- `recall.entities`: names that matter to you (clients, products, people). Recall stays quiet unless your
  message names something it knows, so adding them makes `recall_memory` useful.
- `context.files` and `context.timezone`: text files `get_context` hands Claude at the start of every
  conversation (say, a note on who you are and what you work on) and your time zone. See
  [configuration.md](configuration.md).
- `quietmem forget --project <label>` deletes a label's indexed fragments (also delete
  `~/.quietmem/imports/claude-ai/` or `~/.quietmem/notes/`, or the next sweep indexes them again).
  `quietmem stats` shows how recall has behaved.

`save_memory` refuses text that looks like a key, token or password.

## 9. Try it

Start a new conversation in Desktop and write:

> What's today's date, and what do you remember about <a topic you discussed before>?

Claude should call `get_context` and then `search_memory`. Then ask it to save something:

> Save this: I prefer weekly status emails on Mondays, short, with blockers first.

Open another conversation and ask about status emails. It should find the note.

## What this does not do

- It does not read your Desktop conversations as they happen. Anything not saved with `save_memory` is
  picked up only when you import a newer export (step 7).
- Claude decides when to call the tools. The preference in step 6 makes it reliable, not certain. If it
  forgets, say "check your memory".
- The **Code** tab in Desktop is Claude Code. Use the hooks there instead: `quietmem install claude-code --write`.

## Uninstall

Remove the `quietmem` entry from `claude_desktop_config.json`, then see [Uninstall](../README.md#uninstall).

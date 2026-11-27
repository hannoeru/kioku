# Dashboard

The owner opens the Kioku origin in a browser. The Worker serves the Vue app from its static assets on every path that is not a Worker route, and the app calls `/api/v1` with the `__Host-kioku_session` cookie and the `X-Kioku-CSRF` header. Without a session, the app sends the browser to `/login?return_to=<path>`.

## Sub-features

- `sign-in-redirect`: with no session cookie, opening `/vaults/personal/notes` ends on `/login`, and `/login` goes on to GitHub with the path in `return_to`.
- `shell`: the Nuxt UI dashboard layout. A collapsible sidebar with the logo, the navigation (Notes, Search, Graph, Activity, Health, Settings), the vault, the signed-in user and a color-mode switch. On a phone the sidebar is a menu.
- `list`: the notes list panel with type, status, folder and sort filters in the address, "Show more notes" for the next cursor page, and the arrow keys to step through notes.
- `palette`: ⌘K or Ctrl+K opens the search palette. It searches notes through the API, links to each note and to the search page, and lists the pages and the color modes.
- `search`: the search page with the query, the filters, the result count and the server notice. A plain query runs keyword search and search by meaning together.
- `graph`: the Graph page (`/vaults/<vault>/graph`) draws the notes and links of `GET /api/v1/vaults/<vault>/graph` on a canvas. Drag to pan, scroll or pinch or the + / - / fit buttons to zoom, drag a note to pin it, hover to see its title and neighbors, click to open it. The filters (find, type, status, folder, notes without links, unresolved links, color by type or folder) live in the address. `?focus=<id>&depth=1..3` is the local graph, which "Show in graph" on the note panel opens. A visually hidden list of the notes is the keyboard path.
- `read`: the note panel beside the list (a full page on a phone) with the Read, Edit and History tabs. Read shows Markdown with links. A resolved `[[wikilink]]` opens the target note, an unresolved one is marked, an observation line shows its category, and the side column lists links to and from the note.
- `untrusted-text`: raw HTML in a note shows as text, `javascript:` links do not open, and images are links that never load.
- `edit-conflict`: an edit through PATCH with `if_version`. When the note changed meanwhile, the tab shows the current text and a diff, and "Save my version over version N" retries on the new version.
- `history`: the version table, a diff between any two versions, and restore after a confirmation modal.
- `archive` and `delete`: the "Archive or delete" modal of the note panel. Archive with a reason; delete only after typing `delete`, then the same modal shows the dates until which backup copies remain.
- `vault-description`: Settings, Vaults (`/settings/vaults`). "Edit description" opens a one-line field (at most 200 characters); Save sends `PATCH /api/v1/vaults/<vault>` and shows the saved text in the list.
- `tokens`: Settings, Tokens (`/settings/tokens`) is the only token page. Create shows the plaintext once in a modal with a copy button; revoke after a confirmation modal ends the token. `/tokens` is no Worker route, so a navigation there gets the dashboard.
- `clients`: Settings, Connected clients (`/settings/clients`), and revoke with a confirmation modal.
- `activity`, `health` and `export`: the audit log table with paging (`/vaults/<vault>/activity`, also filtered to one note from the note panel), the latest reconcile report or "No reconcile report exists yet" (`/vaults/<vault>/health`), and the zip download (Settings, Export).
- `keyboard`: the first Tab reaches "Skip to content", Enter moves focus to `main`, every modal opens with focus on Cancel (or its first field), Escape closes it, and focus goes back to the button that opened it.
- `csp`: the production build under the CSP from `_headers`. No page load, modal, palette or theme switch causes a violation, and no request leaves the origin.

## How to get to it (user POV)

- Open `https://<host>/` and sign in with GitHub. The app opens the notes of the first vault.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. Then `$V session $RUN`, and set the cookie in the browser as `SKILL.md` describes. Open `<origin>/`. Expect the notes list and the user `verify` in the sidebar footer.
- Use a 1320×900 viewport for screenshots, and 390×844 for the phone layout. Take each journey in light and dark mode (the sun or moon button in the sidebar footer, or `localStorage['vueuse-color-scheme']`).
- If `screenshot` never returns (the Mac display sleeps, and Chrome logs `CVDisplayLinkCreateWithCGDisplay failed`), start a fresh session with `--executable-path` set to Playwright's `chrome-headless-shell` (`~/Library/Caches/ms-playwright/chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell`).
- Reka UI keeps `pointer-events: none` on the body while a modal closes. Wait for the modal to leave before you click the next button.
- For drift data, run the nightly job first: `$V http $RUN GET '/cdn-cgi/local/scheduled?cron=0+18+*+*+*&format=json'`. Locally the AI binding is not available, so the report lists each note in "Notes without meaning-search vectors".

Steps:

- **Seed through MCP.** Write an English note with observations and a relation (`- relates_to [[記憶の設計メモ]]`), a Japanese note that links back (`[[Vault design]]`) and to a note that does not exist, a note whose body holds `<img src=x onerror=...>`, `<script>`, a `javascript:` link and an image, and more notes for the list. Keep each `id`.
- **Sign-in redirect.** In a fresh browser with no cookie, open `<origin>/vaults/personal/notes`. Expect the browser on `/login`, then on GitHub with `return_to` in the URL. Do not sign in.
- **List.** Open `<origin>/`. Expect the URL `/vaults/personal/notes`, the seeded notes and "Choose a note" beside them. Choose a filter and check that the address and the list change.
- **Read.** Open each note. Expect the note panel beside the list, the wikilink as a link to the other note, the unresolved one marked, and the observation categories beside their text. On the untrusted note, `document.querySelectorAll('main img, main script').length` is 0, the `javascript:` link has the class `link-blocked`, and `document.title` is still `Kioku`.
- **Palette and search.** Press ⌘K (Meta+k) and type a Japanese word: expect the matching note and "Search all notes for …". Choose that item to open the search page. Choose Meaning and search: locally the AI binding is not available, so expect "found by keyword search" and the server notice.
- **Edit conflict.** Open the Edit tab of a note. Change it through MCP (`memory_edit` with `if_version` 1). In the browser, change the text and save. Expect "This note changed while you were editing" with the diff, then "Save my version over version 2" gives the toast "Saved. This is now version 3."
- **History and restore.** On the History tab, choose two versions and check the diff lines. Click Restore on an older version and confirm in the modal. Expect the toast "Restored. The note is now version N." Then `$V mcp $RUN memory_read '{"ids":["<id>"]}'` shows version N, and `$V mirror` shows the restored text.
- **Archive and delete.** Click "Archive or delete" in the note panel. Archive one note with a reason: expect the toast "Archived.", the `archived` badge, and `memory_read` shows `status: archived`. On another note, type a reason, then `delet` (the button stays disabled), then `delete`, and delete. Expect "Note deleted" with two dates in the modal, "Back to notes" returns to the list without the note, `memory_read` says "Not found", and `$V mirror` fails for its path.
- **Graph.** For a linked vault, add a collection with `kioku collection add` (see [collections.md](collections.md)) whose files link with `- relation [[Title]]` and `[[Title]]` lines, and write a few typed notes that link to them through MCP. The Queue derives the links locally, without Workers AI: `$V api $RUN GET '/vaults/personal/graph?include_unresolved=true'` lists the nodes, the edges and the unresolved targets. Open `/vaults/personal/graph`. Expect the count badge (`N notes, M links`), the legend and the drawing. Type a title in "Find a note" and press Enter: the view centers on it. Point to a node: its edges turn teal and the card shows the title, path and link count. Drag a node: "Release 1 pinned" appears. Click a node: the note opens. "Show in graph" on the note panel opens `?focus=<id>`, the local graph. Tab past the zoom buttons: the list of notes appears and the focused note is highlighted. The `mouse wheel` command does not reach the canvas; zoom with the + and - buttons, or dispatch a `WheelEvent` on the canvas.
- **Vault description.** Open `/settings/vaults`. A vault without a description shows "No description". Click "Edit description", type a line and Save. Expect the toast "Saved the description of <vault>.", the text in the list, and the same text in the `initialize` instructions and in `memory_status`.
- **Tokens.** Create a token. Expect the plaintext once in a modal. Headless Chrome has no clipboard permission, so the copy button shows "Copy failed"; to check the success path, replace `navigator.clipboard` in the page with a stub and expect "Copied". Use the token with `KIOKU_VERIFY_TOKEN=<token> $V context $RUN` (expect 200) without printing it. Revoke it in the browser and confirm; the same call now gets 401. Open a revoke modal for another token and press Escape: the modal closes, the token stays, and focus is on its Revoke button.
- **Connected clients, activity, health, export.** The local run has no OAuth grant, so expect "No app is connected." Activity lists each change with "Kioku dashboard" or the token name, and the activity button in the note panel filters it to that note. Health shows the report or "No reconcile report exists yet". For export, `fetch` the "Export as zip" link from the page: expect 200, `application/zip`, the attachment file name and bytes that start with `PK`.
- **Keyboard and layout.** Press Tab on a note page: "Skip to content" first, then Enter moves focus to `main`. At 390 px wide, `document.documentElement.scrollWidth` equals the viewport width on each page, the note fills the page, and its close button returns to the list.
- **CSP on the production build.** The dev server sends no CSP. Copy `<run>/vite.config.mjs` to `<run>/preview.config.mjs` with a second free port (in `server`, a new `preview` block and `PUBLIC_ORIGIN`), a copy of `state/` and its own cache directory. In `packages/worker/`, run `KIOKU_PUBLIC_ORIGIN=https://kioku.example.com pnpm exec vite build --config <run>/preview.config.mjs`, then the same with `vite preview`. A page navigation gets the `Content-Security-Policy` header. Start a fresh browser with `--init-script` set to a script that appends each `securitypolicyviolation` event to `localStorage`, set the session cookie for the preview origin, start `network har start`, and visit every page in light and dark mode at both widths with the modals, the palette and a save. Expect an empty violation list (inject a `<style>` once at the end to see that the recorder works), and only the preview origin, `data:` URLs and the DM Sans font origins (`fonts.googleapis.com`, `fonts.gstatic.com`) in the HAR. Stop `vite preview` by its process ID before `down`.

## Unverified here

- GitHub sign-in itself, and revoking a connected app: a local run has no GitHub and no OAuth grant. The worker tests cover the client list and revoke.
- The real clipboard: headless Chrome refuses clipboard writes.

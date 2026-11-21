# Dashboard

The owner opens the Kioku origin in a browser. The Worker serves the Vue app from its static assets on every path that is not a Worker route, and the app calls `/api/v1` with the `__Host-kioku_session` cookie and the `X-Kioku-CSRF` header. Without a session, the app sends the browser to `/login?return_to=<path>`.

## Sub-features

- `sign-in-redirect`: with no session cookie, opening `/vaults/personal/notes` ends on `/login`, and `/login` goes on to GitHub with the path in `return_to`.
- `list`: the notes list with type, status, folder and sort filters in the address, and "Show more notes" for the next cursor page.
- `search`: the search mode switch (auto, keyword, meaning), the mode that answered (`mode_used`) and the server notice.
- `read`: Markdown with links. A resolved `[[wikilink]]` opens the target note, an unresolved one is marked, an observation line shows its category, and the side panel lists links to and from the note.
- `untrusted-text`: raw HTML in a note shows as text, `javascript:` links do not open, and images are links that never load.
- `edit-conflict`: an edit through PATCH with `if_version`. When the note changed meanwhile, the page shows the current text and a diff, and "Save my version over version N" retries on the new version.
- `history`: the version list, a diff between any two versions, and restore after a confirmation dialog.
- `archive` and `delete`: archive with a reason; delete only after typing `delete`, then the page with the dates until which backup copies remain.
- `tokens`: `/settings/tokens` is the only token page. Create shows the plaintext once with a copy button; revoke after a confirmation dialog ends the token. `/tokens` is no Worker route, so a navigation there gets the dashboard.
- `clients`: the connected apps and revoke with a confirmation dialog.
- `audit`, `drift` and `export`: the audit log with paging, the latest reconcile report (or "no report yet"), and the zip download.
- `keyboard`: the first Tab reaches "Skip to content", Enter moves focus to the main content, every dialog opens as a modal with focus on Cancel, and Escape closes it.

## How to get to it (user POV)

- Open `https://<host>/` and sign in with GitHub. The app opens the notes of the first vault.

## Driving it with kioku-verify

Preconditions:

- Baseline from the README. Then `$V session $RUN`, and set the cookie in the browser as `SKILL.md` describes. Open `<origin>/`. Expect the notes list and "Signed in as verify".
- Use a 1320×900 viewport for screenshots, and 390×844 for the narrow layout check.
- The run serves the dashboard from source. UnoCSS adds the styles of a view that loads late a moment after the view renders, so wait for a styled element (for example the page title at 24px) before a screenshot.
- For drift data, run the nightly job first: `$V http $RUN GET '/cdn-cgi/local/scheduled?cron=0+18+*+*+*&format=json'`.

Steps:

- **Seed through MCP.** Write an English note with observations and a relation (`- relates_to [[記憶の設計メモ]]`), a Japanese note that links back (`[[Vault design]]`) and to a note that does not exist, a note whose body holds `<img src=x onerror=...>`, `<script>`, a `javascript:` link and an image, and a pinned note. Keep each `id`.
- **Sign-in redirect.** In a fresh browser with no cookie, open `<origin>/vaults/personal/notes`. Expect the browser on `/login`, then on GitHub with `return_to` in the URL. Do not sign in.
- **List.** Open `<origin>/`. Expect the URL `/vaults/personal/notes` and the seeded notes. Choose a filter and check that the address and the list change.
- **Read.** Open each note. Expect the wikilink as a link to the other note, the unresolved one marked, and the observation categories beside their text. On the untrusted note, `document.querySelectorAll('main img, main script').length` is 0, the `javascript:` link has the class `link-blocked`, and `document.title` is still `Kioku`.
- **Search.** Search `Durable Object` in keyword mode: expect results with snippets. Locally the AI binding is not available, so a meaning search shows "found by keyword search" and the server notice.
- **Edit conflict.** Open the edit page of the pinned note. Change it through MCP (`memory_edit` with `if_version` 1). In the browser, change the text and save. Expect "This note changed while you were editing" with the diff, then "Save my version over version 2" gives "Saved. This is now version 3."
- **History and restore.** On the history page, choose two versions and check the diff lines. Click Restore on an older version and confirm in the dialog. Expect "Restored. The note is now version N." Then `$V mcp $RUN memory_read '{"ids":["<id>"]}'` shows version N, and `$V mirror` shows the restored text.
- **Archive and delete.** Archive one note with a reason: expect the `archived` badge, and `memory_read` shows `status: archived`. On another note, type a reason, then `delet` (the button stays disabled), then `delete`, and delete. Expect the "Note deleted" page with two dates, `memory_read` "Not found", and `$V mirror` failing for its path.
- **Tokens.** Create a token. Expect the plaintext once and "Copied" after the copy button. Use it with `KIOKU_VERIFY_TOKEN=<token> $V context $RUN` (expect 200) without printing it. Revoke it in the browser and confirm; the same call now gets 401. Open a revoke dialog for another token and press Escape: the dialog closes and the token stays.
- **Connected apps, audit, drift, export.** The local run has no OAuth grant, so expect "No app is connected". The audit log lists each change with "Kioku dashboard" or the token name. Drift shows the report or "No reconcile report exists yet". For export, `fetch` the "Export as zip" link from the page: expect 200, `application/zip`, the attachment file name and bytes that start with `PK`.
- **Keyboard and layout.** Press Tab on a note page: "Skip to content" first, then Enter moves focus to `main`. At 390 px wide, `document.documentElement.scrollWidth` equals the viewport width on each page.

## Unverified here

- GitHub sign-in itself, and revoking a connected app: a local run has no GitHub and no OAuth grant. The worker tests cover the client list and revoke.

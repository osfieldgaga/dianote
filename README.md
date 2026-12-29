# Dianote

Notes and tasks, organized into projects. The full plan is in `docs/`.
All four phases are in: notes and projects, links and Next, project graphs, and the Overview.

## Run it on your laptop

    npm install
    npm run dev

Then open http://localhost:5180.

Your notes and files are stored in `local-data/`. It is not part of the
repository, so back it up or use **Export everything** in the sidebar.

## Check it

    npm run typecheck
    npm test            # Markdown, dates, API, sync and sign-in
    npm run test:e2e    # the real app in Chrome, with its own database

## Where things are

- `src/` – the interface. `src/store.ts` saves and syncs, `src/editor/markdown.ts` reads and writes Markdown.
- `worker/` – the API and sign-in check (Cloudflare Worker).
- `shared/` – rules used by both sides.
- `shared/graph.ts` – what is ready, blocked or a loop. No interface code.
- `src/graph/` – the canvas and its layout.
- `migrations/` – the database.

## Shortcuts

| Key | Action |
| --- | --- |
| Ctrl/Cmd K | Search and commands |
| C | New item |
| J / K, Enter | Move through a list, open |
| S, D, Shift D | Status, due date, start date |
| M, T, Delete | Move to a project, switch note/task, delete |
| B, A, R | Add what comes before, what comes after, or a related item |
| G then I / N / A / O | Go to Inbox / Next / All items / Overview |
| Ctrl/Cmd Z | Undo (inside a note, undoes typing) |
| Esc | Leave the text, so single keys work |

## On a graph

- Double-click empty space to add a box, or a box to open it.
- Pull an arrow from the edge of a box to another box to link them, or into empty space to create the next one.
- Drop an arrow onto another arrow to merge both in a junction.
- To link a task to one in another project, select it and press B or A, or use its page. The other task shows up beside it with a dotted border. Double-click that to go to its project.
- Click an arrow to change, reverse or delete it.
- Shift-drag selects several boxes. Delete removes what is selected.

## Before putting it online

The app refuses every request until these are set for the Worker:
`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ALLOWED_EMAIL`, from Cloudflare Access.
The real database ID comes from `DIANOTE_D1_ID`. Keep all of them out of the repository.

## License

Free to use, including at work, and to change for your own use. Not to be distributed. See [LICENSE](LICENSE).

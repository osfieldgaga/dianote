# Dianote

[![React 19](https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white)](https://react.dev)
[![TypeScript 7](https://img.shields.io/badge/TypeScript-7-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![License: free to use](https://img.shields.io/badge/license-free_to_use-0f766e)](LICENSE)

Notes and tasks, organized into projects. The full plan is in `docs/`.
It is meant to be used with an AI agent, and can serve as its knowledge base.
All four phases are in: notes and projects, links and Next, project graphs, and the Overview.

## What it looks like

The tasks in these pictures are made up.

**A project as a graph.** Arrows show what has to be finished first. Gray boxes are still blocked.

![A graph of eight linked tasks: three done, two in progress and three blocked](docs/images/graph.png)

**The same project as a timeline.** Striped bars are estimates, and the diamond is a milestone.

![A timeline of the same tasks, with a bar for each and a line marking today](docs/images/timeline.png)

**The Overview.** All projects, and which ones wait for others.

![Three projects with arrows to a fourth, which is blocked by them](docs/images/overview.png)

## Run it on your laptop

    npm install
    npm run dev

Then open http://localhost:5180.

Your notes and files are stored in `local-data/`. It is not part of the
repository, so back it up or use **Export everything** in the sidebar.

## Use it with an AI agent

Open this folder in an agent such as Claude Code while the app is running. Your notes, tasks
and the links between them then work as a knowledge base: the agent can read them, answer from
them and add to them through the app's API (`GET /api/sync`, `POST /api/changes`).

What the agent reads is sent to the AI service behind it.

**Import a file.** Type `/import-tasks` with a file, or ask for it in your own words. It turns
these into tasks, milestones, notes and links:

- pictures of a graph or whiteboard
- spreadsheets: Excel, ODS, CSV
- diagrams: draw.io, Excalidraw, Mermaid, Graphviz, Visio
- PDF, Word, PowerPoint, Markdown and plain text
- exports from MS Project (XML), Trello, Jira, GitHub and calendars

It asks which project the file belongs in, checks for mistakes and likely duplicates before
saving, and can undo an import. Spreadsheets need Python with `openpyxl`, and Office files
other than `.xlsx` need LibreOffice. The skill is in `.claude/skills/import-tasks/`.

**Export a Gantt chart.** Type `/export-gantt`, or ask for one. It saves a project, or all of them,
as an Excel Gantt chart, and as a PDF if you want. The bars follow the dates in the sheet, so it can
be edited in Excel. It needs the same Python package, and LibreOffice for the PDF. The skill is in
`.claude/skills/export-gantt/`.

**Sync with a tracker made in Claude.** Type `/link-artifact` with the link of a Claude Sheet to tie it to
a project, once. After that, `/sync-artifact` brings changes across both ways whenever you ask, like a
pull and a push. If both sides changed the same thing, it asks which to keep. The Sheet has to use the
Dianote tracker columns, and `/link-artifact` can make one. It needs the Claude Docs connector and the same
Python package. The links are kept in `local-data/links/`.

```mermaid
flowchart TB
    link["/link-artifact<br>ties one Sheet to one project, once"]
    sheet["Claude Sheet"]
    last["What both said<br>at the last sync"]
    project["Dianote project"]
    compare{"/sync-artifact<br>what changed?"}
    copy["Goes to the other side"]
    ask["You decide"]
    write["Updates the Sheet,<br>then Dianote"]
    check["Compares again:<br>in sync"]

    link --> sheet & project
    sheet --> compare
    last --> compare
    project --> compare
    compare -->|"on one side only"| copy
    compare -->|"the same field on both,<br>or a task gone from one"| ask
    copy --> write
    ask --> write
    write --> check
    check -.->|"remembered for next time"| last
```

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
- `src/timeline/` – the timeline, and how missing dates are estimated.
- `migrations/` – the database.

## Shortcuts

| Key | Action |
| --- | --- |
| Ctrl/Cmd K | Search and commands |
| C | New item |
| J / K, Enter | Move through a list, open |
| S, D, Shift D | Status, due date, start date |
| M, T, Delete | Move to a project, switch note/task, delete |
| Shift M | Make a task a milestone, or an ordinary task again |
| B, A, R | Add what comes before, what comes after, or a related item |
| G then I / N / A / O | Go to Inbox / Next / All items / Overview |
| Ctrl/Cmd \ | Hide or show the sidebar |
| Ctrl/Cmd Shift \ | Hide or show the details beside a note |
| Ctrl/Cmd Z | Undo (inside a note, undoes typing) |
| ? | Show all shortcuts |
| Esc | Leave the text, so single keys work |

## On a graph

- Double-click empty space to add a box, or a box to open it.
- Pull an arrow from the edge of a box to another box to link them, or into empty space to create the next one.
- Drop an arrow onto another arrow to merge both in a junction.
- To link a task to one in another project, select it and press B or A, or use its page. The other task shows up beside it with a dotted border. Double-click that to go to its project.
- On the Overview, a dotted arrow stands for links between what is inside two projects. Click it to see them.
- Click an arrow to change, reverse or delete it.
- A milestone has a blue outline, and is filled blue once it is done.
- **Export** saves the whole graph as a PNG or a PDF, leaving out what you have hidden. The timeline has the same button, and uses the zoom you chose.
- Shift-drag selects several boxes. Delete removes what is selected.

## On a timeline

Each project has a Timeline, and so does the Overview, with one bar for each project. Work is listed in the order it is meant to be done. It is read-only.

- Dates you set are used as they are. A finished task ends on the day you finished it.
- Striped bars are estimates, which are never saved. A task starts when everything before it is finished, and not before today. It lasts until its due date, or one day without one.
- A diamond shows when a milestone is due, or is estimated to be finished. It is filled once done. The Overview shows them on their project's row.
- Red shows work that is late: an overdue task, or a project whose tasks run past its due date.
- A red arrow means that something is planned to start before what it waits for is finished.

## Before putting it online

The app refuses every request until these are set for the Worker:
`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `ALLOWED_EMAIL`, from Cloudflare Access.
The real database ID comes from `DIANOTE_D1_ID`. Keep all of them out of the repository.

## License

Free to use, including at work, and to change for your own use. Not to be distributed. See [LICENSE](LICENSE).

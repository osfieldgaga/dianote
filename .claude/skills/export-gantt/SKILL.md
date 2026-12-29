---
name: export-gantt
description: Export a Dianote project, or all projects, as a standard Gantt chart in Excel, and as PDF if wanted. Use when the user asks for a Gantt chart, a project schedule or a plan to share as a spreadsheet or PDF.
---

# Export a Gantt chart

Run from the repository root, with the app running (`npm run dev`). It only reads from Dianote.

1. **Choose the project.** `node .claude/skills/export-gantt/scripts/export.ts projects` lists them.
   If the user's message does not name one that matches exactly one project, ask with AskUserQuestion.
   `all` puts every project in one chart, one section each.
2. **Export.**

       node .claude/skills/export-gantt/scripts/export.ts <project id | all> [--pdf] [--out FILE.xlsx] [--scale days|weeks|months]

   The file goes to `~/Downloads` unless `--out` says otherwise, and never replaces an existing file.
   Add `--pdf` when the user wants to print, send or present it. The scale is chosen by length.
3. **Look at it.** Make a PDF (in the scratchpad if the user did not ask for one) and read it before
   saying it is done.
4. **Report** where the file is, and what the script printed about estimated dates and items left out.

## What is in the chart

- Rows are grouped by the `- Phase: …` line in a task's text, if there is one. `- Owner: …` fills
  "Assigned to", and `- Progress: 40%` fills Progress. Finished tasks are 100%, tasks not started 0%.
  A task in progress without that line stays blank, because Dianote does not record how far it is.
- Dates are the planned ones. Missing dates are estimated as on Dianote's timeline, and shown paler
  and in italics. A finished task without a due date ends on the day it was finished.
- Notes, and skipped, cancelled or archived tasks, are left out.
- Bars follow the Start, End and Progress cells, so the chart can be edited in Excel. It is a copy:
  changes there do not go back to Dianote.

The layout is the usual spreadsheet Gantt chart, made from scratch. Do not add other people's
templates to this repository: the well-known ones do not allow distribution.

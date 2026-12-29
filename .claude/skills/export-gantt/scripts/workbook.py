"""Writes a Gantt chart workbook. Reads the rows as JSON from standard input. Used by export.ts."""
import datetime as dt
import json
import sys

from openpyxl import Workbook
from openpyxl.formatting.rule import FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter as letter

plan = json.load(sys.stdin)
day = dt.date.fromisoformat
DARK, BAR, PALE, PHASE, LINE, RED = "1F6F8B", "8CC4D6", "D3E8EE", "44546A", "D9D9D9", "D93025"
HEAD, FIRST, COLUMNS = 5, 6, 7  # header row, first row of the list, columns before the calendar


def font(size=11, **style):
    return Font(name="Calibri", size=size, **style)


def fill(color):
    return PatternFill("solid", start_color=color, end_color=color)


rows = [row for section in plan["sections"] for row in section["rows"]]
today = day(plan["today"])
begin, end = min(day(r["start"]) for r in rows), max(day(r["end"]) for r in rows)
length = (end - begin).days
scale = plan.get("scale") or ("days" if length <= 75 else "weeks" if length <= 7 * 110 else "months")

# The first day of each calendar column, with a little room after the last bar.
if scale == "months":
    ticks, at = [], begin.replace(day=1)
    while at <= end or len(ticks) < 12:
        ticks.append(at)
        at = (at + dt.timedelta(days=32)).replace(day=1)
else:
    step = 1 if scale == "days" else 7
    monday = begin - dt.timedelta(days=begin.weekday())
    weeks = max((end - monday).days // 7 + 2, 4 if scale == "days" else 16)
    ticks = [monday + dt.timedelta(days=n * step) for n in range(weeks * 7 // step)]
if len(ticks) > 16000:
    sys.exit("The dates are too far apart for this scale. Use --scale months.")

book = Workbook()
sheet = book.active
sheet.title = "Gantt"
sheet.sheet_view.showGridLines = False
sheet["A1"] = plan["title"]
sheet["A1"].font = font(size=18, bold=True, color=PHASE)
# Set as text, so that a title starting with "=" is not taken for a formula.
sheet["A1"].data_type = "s"
for label, cell, value in (("Project start", "A2", begin), ("Exported on", "A3", today)):
    sheet[cell] = f"{label}: {value:%b} {value.day}, {value.year}"
    sheet[cell].font = font(color="666666")

for n, (name, width) in enumerate((("Task", 52), ("Assigned to", 13), ("Progress", 10), ("Start", 12), ("End", 12), ("Days", 7), ("Estimated", 3)), 1):
    sheet.merge_cells(start_row=HEAD - 1, end_row=HEAD, start_column=n, end_column=n)
    cell = sheet.cell(HEAD - 1, n, name)
    cell.font, cell.fill = font(bold=True, color="FFFFFF"), fill(PHASE)
    cell.alignment = Alignment(horizontal="left" if n == 1 else "center", vertical="center")
    sheet.column_dimensions[letter(n)].width = width
sheet.column_dimensions[letter(COLUMNS)].hidden = True

thin = Side(style="thin", color=LINE)
group_start = None
for n, tick in enumerate(ticks):
    column = COLUMNS + 1 + n
    group = tick.year if scale == "months" else (tick.year, tick.month)
    if group != group_start:
        group_start = group
        size = sum(1 for t in ticks[n:] if (t.year if scale == "months" else (t.year, t.month)) == group)
        name = str(tick.year) if scale == "months" else f"{tick:%b %Y}" if size * (3 if scale == "days" else 3.4) >= 9 else f"{tick:%b}" if size > 1 else ""
        cell = sheet.cell(HEAD - 1, column, name)
        cell.font, cell.fill = font(bold=True, color="FFFFFF"), fill(PHASE)
        cell.alignment = Alignment(horizontal="left")
        if size > 1:
            sheet.merge_cells(start_row=HEAD - 1, end_row=HEAD - 1, start_column=column, end_column=column + size - 1)
    cell = sheet.cell(HEAD, column, tick)
    cell.number_format = "mmm" if scale == "months" else "d"
    cell.font, cell.fill = font(size=8, color="444444"), fill("E9EDF1")
    cell.alignment = Alignment(horizontal="center")
    sheet.column_dimensions[letter(column)].width = 5 if scale == "months" else 3 if scale == "days" else 3.4

first, last = letter(COLUMNS + 1), letter(COLUMNS + len(ticks))
from_ = f"{first}${HEAD}"
to = {"days": from_, "weeks": f"({from_}+6)", "months": f"EOMONTH({from_},0)"}[scale]


def write(at, name, bold=False):
    cell = sheet.cell(at, 1, name)
    cell.data_type = "s"
    cell.font = font(bold=bold, color=PHASE if bold else "000000")
    cell.alignment = Alignment(indent=0 if bold else 1, vertical="center", wrap_text=True)
    lines = -(-len(name) // 50)
    sheet.row_dimensions[at].height = max(19, 15 * lines + 3)
    for column in range(1, COLUMNS + len(ticks) + 1):
        side = sheet.cell(at, column)
        weekend = scale == "days" and column > COLUMNS and ticks[column - COLUMNS - 1].weekday() > 4
        side.border = Border(bottom=thin, left=thin if column > COLUMNS and scale == "months" or column > COLUMNS and scale != "months" and ticks[column - COLUMNS - 1].weekday() == 0 else None)
        if bold and column <= COLUMNS:
            side.fill = fill("E9EDF1")
        elif weekend:
            side.fill = fill("F5F5F5")
        if column > 1:
            side.alignment, side.font = Alignment(horizontal="center", vertical="center"), font(bold=bold)
    sheet.cell(at, 3).number_format = "0%"
    for column in (4, 5):
        sheet.cell(at, column).number_format = "yyyy-mm-dd"


def rule(area, formula, **style):
    sheet.conditional_formatting.add(area, FormulaRule(formula=[formula], **style))


at = FIRST
for section in plan["sections"]:
    tasks = section["rows"]
    if section["name"]:
        a, b = at + 1, at + len(tasks)
        write(at, section["name"], bold=True)
        sheet.cell(at, 3, f"=COUNTIF(C{a}:C{b},1)/ROWS(C{a}:C{b})")
        sheet.cell(at, 4, f"=MIN(D{a}:D{b})")
        sheet.cell(at, 5, f"=MAX(E{a}:E{b})")
        sheet.cell(at, 6, f"=E{at}-D{at}+1")
        rule(f"{first}{at}:{last}{at}", f"AND($D{at}<={to},$E{at}>={from_})", fill=fill(PHASE))
        at += 1
    for task in tasks:
        write(at, task["title"])
        owner = sheet.cell(at, 2, task["owner"] or None)
        if task["owner"]:
            owner.data_type = "s"
        sheet.cell(at, 3, task["progress"])
        sheet.cell(at, 4, day(task["start"]))
        sheet.cell(at, 5, f"=D{at}" if task["milestone"] else day(task["end"]))
        if task["estimated"]:
            sheet.cell(at, COLUMNS, 1)
            for column in (4, 5):
                sheet.cell(at, column).font = font(italic=True, color="777777")
        if task["milestone"]:
            for column in range(COLUMNS + 1, COLUMNS + len(ticks) + 1):
                here = f"{letter(column)}${HEAD}"
                until = to.replace(from_, here)
                cell = sheet.cell(at, column, f'=IF(AND($D{at}>={here},$D{at}<={until}),IF($C{at}=1,"◆","◇"),"")')
                cell.font = font(size=13, bold=True, color=DARK)
        else:
            sheet.cell(at, 6, f"=E{at}-D{at}+1")
        at += 1
bottom = at - 1

# Bars follow the cells, so editing a date in Excel moves them. Milestones have no days, so no bar.
area = f"{first}{FIRST}:{last}{bottom}"
bar = f"ISNUMBER($F{FIRST}),$D{FIRST}<={to},$E{FIRST}>={from_}"
rule(area, f"AND({bar},$C{FIRST}>0,$D{FIRST}+ROUND($C{FIRST}*$F{FIRST},0)-1>={from_})", fill=fill(DARK))
rule(area, f"AND({bar},$G{FIRST}=1)", fill=fill(PALE))
rule(area, f"AND({bar})", fill=fill(BAR))
now = f"AND(TODAY()>={from_},TODAY()<={to})"
rule(area, now, fill=fill("FBE3E1"))
rule(f"{first}{HEAD}:{last}{HEAD}", now, fill=fill(RED), font=Font(bold=True, color="FFFFFF"))
rule(f"E{FIRST}:E{bottom}", f"AND($C{FIRST}<1,$E{FIRST}<TODAY())", font=Font(bold=True, color=RED))

# Legend
at = bottom + 2
for color, text in ((DARK, "Finished"), (BAR, "Planned"), (PALE, "Planned, dates estimated"), (PHASE, "Phase"), ("FBE3E1", "Today"), (None, "Milestone (filled once done)")):
    mark = sheet.cell(at, 2, None if color else "◇ ◆")
    if color:
        mark.fill = fill(color)
    mark.alignment = Alignment(horizontal="center")
    label = sheet.cell(at, 1, text)
    label.alignment, label.font = Alignment(horizontal="right"), font(size=9, color="666666")
    at += 1
sheet.cell(at, 1, "An end date in red has passed without the work being finished.").font = font(size=9, color="666666")
sheet.cell(at, 1).alignment = Alignment(horizontal="right")

sheet.freeze_panes = f"B{FIRST}"
sheet.print_title_rows = f"{HEAD - 1}:{HEAD}"
sheet.page_setup.orientation = "landscape"
sheet.page_setup.paperSize = 8 if len(ticks) > 40 else 9  # A3 or A4
sheet.sheet_properties.pageSetUpPr.fitToPage = True
sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
sheet.page_margins.left = sheet.page_margins.right = 0.4
sheet.print_area = f"A1:{last}{at}"
book.save(sys.argv[1])

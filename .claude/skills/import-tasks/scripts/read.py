"""Prints what a spreadsheet or diagram file holds, compactly. Usage: python3 -I read.py FILE [--sheet NAME]"""
import argparse, base64, csv, datetime, json, pathlib, re, subprocess, tempfile, urllib.parse, warnings, zlib
import xml.etree.ElementTree as ET

warnings.filterwarnings("ignore")
args = argparse.ArgumentParser(description=__doc__)
args.add_argument("file", type=pathlib.Path)
args.add_argument("--sheet", help="only this sheet")
args = args.parse_args()


def show(value):
    if isinstance(value, datetime.datetime):
        return value.date().isoformat() if value.time() == datetime.time() else value.isoformat(" ", "minutes")
    return str(value).strip().replace("\r", "").replace("\n", "\\n")


def as_xlsx(path):
    with tempfile.TemporaryDirectory() as folder:
        subprocess.run(["soffice", "--headless", "--convert-to", "xlsx", "--outdir", folder, str(path.resolve())], check=True, capture_output=True)
        workbook(next(pathlib.Path(folder).glob("*.xlsx")), converted=True)


def workbook(path, converted=False):
    import openpyxl

    values = openpyxl.load_workbook(path, data_only=True)
    formulas = openpyxl.load_workbook(path)
    results = [values[s.title][c.coordinate].value for s in formulas.worksheets for row in s.iter_rows() for c in row if c.data_type == "f"]
    if results and not converted and all(result is None for result in results):
        # Saved by a program that does not calculate. LibreOffice does it while converting.
        return as_xlsx(path)
    for sheet in values.worksheets:
        if args.sheet and sheet.title != args.sheet:
            continue
        source = formulas[sheet.title]
        print(f"\n## {sheet.title} ({sheet.dimensions}{'' if sheet.sheet_state == 'visible' else ', hidden'})")
        for row in source.iter_rows():
            cells, comments = [], []
            for cell in row:
                value = sheet[cell.coordinate].value
                formula = getattr(cell.value, "text", cell.value)
                broken = isinstance(value, str) and re.fullmatch(r"#(NAME\?|REF!|VALUE!|N/A|DIV/0!|NULL!|NUM!)", value)
                if broken:
                    value = f"{value} [formula: {formula}]"
                if value not in (None, ""):
                    cells.append(f"{cell.column_letter}={show(value)}")
                if cell.comment:
                    comments.append(f"  comment on {cell.coordinate}: {show(cell.comment.text)}")
            if cells:
                hidden = " (hidden)" if source.row_dimensions[row[0].row].hidden else ""
                print(f"{row[0].row}{hidden} " + " | ".join(cells))
            if comments:
                print("\n".join(comments))


def table(path):
    data = path.read_bytes()
    for encoding in ("utf-16" if data[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig", "cp1252", "latin-1"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            pass
    try:
        dialect = csv.Sniffer().sniff(text[:10000], ",;\t|")
    except csv.Error:
        dialect = csv.excel_tab if path.suffix.lower() == ".tsv" else csv.excel
    rows = csv.reader(text.splitlines(keepends=True), dialect)
    for number, row in enumerate(rows, 1):
        if any(cell.strip() for cell in row):
            print(number, " | ".join(show(cell) for cell in row))


def plain(html):
    text = re.sub(r"<br\s*/?>|</(div|p)>", " ", html or "", flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    import html as entities

    return " ".join(entities.unescape(text).split())


def drawio(path):
    for page in ET.parse(path).getroot().iter("diagram"):
        print(f"\n## {page.get('name')}")
        model = page.find("mxGraphModel")
        if model is None:
            packed = zlib.decompress(base64.b64decode(page.text), -15).decode()
            model = ET.fromstring(urllib.parse.unquote(packed))
        cells = {}
        for node in model.iter():
            # A shape with extra data is wrapped, and the wrapper has the ID and label.
            cell = node if node.tag == "mxCell" else node.find("mxCell")
            if cell is None or node.tag == "root" or (node.get("id") is None):
                continue
            cells[node.get("id")] = (cell, plain(node.get("value") or node.get("label")))

        def corner(ident):
            x = y = 0.0
            while ident in cells:
                cell = cells[ident][0]
                at = cell.find("mxGeometry")
                if at is not None and cell.get("vertex"):
                    x, y = x + float(at.get("x", 0)), y + float(at.get("y", 0))
                ident = cell.get("parent")
            return x, y

        for ident, (cell, label) in cells.items():
            style = cell.get("style") or ""
            if cell.get("vertex"):
                at = cell.find("mxGeometry")
                x, y = corner(ident)
                w, h = (float(at.get(k, 0)) if at is not None else 0 for k in ("width", "height"))
                print(f"box {ident} {label!r} centre=({x + w / 2:.0f},{y + h / 2:.0f}) size=({w:.0f},{h:.0f}) parent={cell.get('parent')} style={style}")
            elif cell.get("edge"):
                print(f"arrow {ident} {cell.get('source')} -> {cell.get('target')} {label!r} style={style}")


def excalidraw(path):
    elements = [e for e in json.loads(path.read_text("utf-8"))["elements"] if not e.get("isDeleted")]
    inside = {e["containerId"]: e["text"] for e in elements if e["type"] == "text" and e.get("containerId")}
    for e in elements:
        if e["type"] in ("arrow", "line"):
            ends = [(e.get(k) or {}).get("elementId") for k in ("startBinding", "endBinding")]
            points = e.get("points") or [[0, 0]]
            path_ends = [f"({e['x'] + p[0]:.0f},{e['y'] + p[1]:.0f})" for p in (points[0], points[-1])]
            print(f"{e['type']} {ends[0]} -> {ends[1]} {inside.get(e['id'], '')!r} from {path_ends[0]} to {path_ends[1]} heads=({e.get('startArrowhead')},{e.get('endArrowhead')}) {e.get('strokeStyle')}")
        elif not e.get("containerId"):
            label = e.get("text") or inside.get(e["id"], "")
            print(f"{e['type']} {e['id']} {label!r} centre=({e['x'] + e['width'] / 2:.0f},{e['y'] + e['height'] / 2:.0f}) size=({e['width']:.0f},{e['height']:.0f}) stroke={e.get('strokeColor')} fill={e.get('backgroundColor')}")


kind = args.file.suffix.lower()
if kind in (".xlsx", ".xlsm"):
    workbook(args.file)
elif kind in (".xls", ".ods"):
    as_xlsx(args.file)
elif kind in (".csv", ".tsv"):
    table(args.file)
elif kind in (".drawio", ".dio"):
    drawio(args.file)
elif kind == ".excalidraw":
    excalidraw(args.file)
else:
    raise SystemExit(f"{kind or 'This file'} is not read by this script. See the table in SKILL.md.")

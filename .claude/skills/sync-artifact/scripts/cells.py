"""Prints the cells of an .xlsx file as JSON. Usage: python3 -I cells.py FILE"""
import datetime, json, sys, warnings
import openpyxl

warnings.filterwarnings("ignore")


def text(value):
    if value is None:
        return ""
    if isinstance(value, datetime.datetime):
        return value.date().isoformat() if value.time() == datetime.time() else value.isoformat(" ")
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    return str(value)


book = openpyxl.load_workbook(sys.argv[1], data_only=True)
json.dump({s.title: [[text(v) for v in row] for row in s.iter_rows(min_row=1, min_col=1, values_only=True)] for s in book.worksheets}, sys.stdout)

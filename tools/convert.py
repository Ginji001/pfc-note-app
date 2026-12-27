# -*- coding: utf-8 -*-
"""文部科学省「日本食品標準成分表（八訂）増補2023年」本表Excel → data/foods.json

GitHub Actions（.github/workflows/update-foods.yml）が公式サイトから最新のExcelを取って実行する。
使い方: python tools/convert.py <本表.xlsx> <出力 data/foods.json> <元ファイルURL>

記号の扱い（成分表の凡例）:
  数値 / (数値) / 数値† -> 数値   Tr, (Tr), (0) -> 0   - , 空欄, * -> null
"""
import json
import re
import sys

import openpyxl

COLS = [('kcal', 'ENERC_KCAL'), ('prot', 'PROT-'), ('fat', 'FAT-'),
        ('cho', 'CHOCDF-'), ('fib', 'FIB-'), ('nacl', 'NACL_EQ')]


def num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        x = round(float(v), 3)
        return int(x) if x == int(x) else x
    s = str(v).strip().replace('（', '(').replace('）', ')').replace('†', '')
    if s in ('', '-', '－', '―', '‐', '*'):
        return None
    if s in ('Tr', '(Tr)', '(0)'):
        return 0
    m = re.fullmatch(r'\(?([0-9.]+)\)?', s)
    if not m:
        raise ValueError('読めない値: %r' % v)
    return num(float(m.group(1)))


def main(path, out, url):
    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.worksheets[0]
    rows = ws.iter_rows(values_only=True)
    updated, idrow, i = None, None, 0
    for row in rows:
        i += 1
        vals = [str(v).strip() for v in row if v is not None]
        for v in vals:
            if '更新日' in v and not updated:
                updated = v.split('：')[-1].split(':')[-1].strip()
        if '成分識別子' in vals:
            idrow = {str(v).strip(): j for j, v in enumerate(row) if v is not None}
            break
    if not idrow:
        sys.exit('成分識別子の行が見つからない')
    miss = [c for _, c in COLS if c not in idrow]
    if miss:
        sys.exit('識別子が見つからない: %s' % miss)

    groups = {}
    for w in wb.worksheets[1:]:
        m = re.match(r'\s*(\d+)\s*(.+)', w.title)
        if m:
            groups['%02d' % int(m.group(1))] = m.group(2).strip()

    foods = []
    for row in rows:
        if len(row) < 4 or not row[1] or not re.fullmatch(r'\d{4,5}', str(row[1]).strip()):
            continue
        no = str(row[1]).strip().zfill(5)
        name = ' '.join(str(row[3]).replace('　', ' ').split())
        foods.append([no, str(row[0]).strip().zfill(2), name] + [num(row[idrow[c]]) for _, c in COLS])
    wb.close()

    if len(foods) < 2000:
        sys.exit('食品数が少なすぎる（%d）。Excelの形が変わった可能性' % len(foods))
    data = {
        'meta': {
            'citation': '日本食品標準成分表（八訂）増補2023年から引用',
            'source': '文部科学省 科学技術・学術審議会 資源調査分科会報告',
            'url': 'https://www.mext.go.jp/a_menu/syokuhinseibun/mext_00001.html',
            'file': url,
            'updated': updated,
            'basis': '可食部100g当たり',
            'cols': ['no', 'group', 'name'] + [k for k, _ in COLS],
            'count': len(foods),
        },
        'groups': groups,
        'foods': foods,
    }
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(data, f, ensure_ascii=False, separators=(',', ':'))
    print('%d 食品 / 更新日 %s' % (len(foods), updated))


if __name__ == '__main__':
    main(*sys.argv[1:4])

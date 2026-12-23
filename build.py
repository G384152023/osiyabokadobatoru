#!/usr/bin/env python3
"""src/ の中身を1枚の index.html にまとめる。使い方: python3 build.py"""
import json, re
from pathlib import Path
here = Path(__file__).resolve().parent
src = here / 'src'

def inline(m):
    name = m.group(1)
    text = (src / name).read_text(encoding='utf8')
    if name == 'cards.json':
        body = 'const CARDS_DATA = ' + json.dumps(json.loads(text), ensure_ascii=False) + ';'
    else:
        body = '\n' + text
    if '</script' in body:
        raise SystemExit(f'{name} の中に </script があるのでまとめられません')
    return f'<script>{body}</script>'

html = re.sub(r'<script src="([\w.]+)"></script>', inline, (src / 'index.html').read_text(encoding='utf8'))
(here / 'index.html').write_text(html, encoding='utf8')
print('index.html を作りました', len(html.encode('utf8')), 'bytes')

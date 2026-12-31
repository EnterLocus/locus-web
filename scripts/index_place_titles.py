"""Export public titles for only the Rooms and Views in the Web catalog."""
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
LANGS = ['zh-Hans', 'zh-Hant', 'ja', 'ko', 'de', 'fr', 'es']


def main():
    content = json.loads(Path(sys.argv[1]).read_text())['packages']
    cat = json.loads((ROOT / 'public/cdn/catalog.json').read_text())
    # These are plain names, never native asset payloads or license text.
    table = {}
    for item in cat['rooms'] + cat['views']:
        if item.get('webTitles'):
            table[item['title']] = [item['webTitles'][loc] for loc in LANGS]
            continue
        lib = content[item['id']]
        table[item['title']] = [lib.get(loc, {}).get('title', item['title']) for loc in LANGS]
        for key, fields in [('seatTitles',item.get('seats', [])),
                            ('seatGroupTitles',item.get('seatGroups', [])),
                            ('lightTitles',item.get('lighting', {}).get('luminaireGroups', []))]:
            for entry in fields:
                name = entry.get('title') or entry.get('displayName')
                local = [lib.get(loc, {}).get(key, {}).get(entry['id']) for loc in LANGS]
                if name and any(local):
                    table.setdefault(name, [value or name for value in local])
    (ROOT / 'src/i18n/places.json').write_text('{\n' + ',\n'.join(
        '  ' + json.dumps(k, ensure_ascii=False) + ': ' + json.dumps(v, ensure_ascii=False)
        for k, v in sorted(table.items())) + '\n}\n')


if __name__ == '__main__':
    main()

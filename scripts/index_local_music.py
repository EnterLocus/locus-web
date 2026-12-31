"""Index only the approved Room archives supplied on disk by the owner.

No network and no public output of audio. Run with a path to the Gallery
place-examples.json and the SHA-256 library root. --private-zip can create an
optional one-file import for the owner outside the site and build directories.
"""
import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_STORED

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / 'src/audio/roomTracks.json'


def digest(data):
    return hashlib.sha256(data).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('examples', type=Path)
    parser.add_argument('library', type=Path)
    parser.add_argument('--private-zip', type=Path)
    args = parser.parse_args()
    dest = args.private_zip
    if dest and (dest.exists() or any((ROOT / d).resolve() in dest.resolve().parents
                                      for d in ('public', 'dist', 'cdn-dist', 'r2-cdn'))):
        raise ValueError('Choose a new private output outside the public and build folders')
    examples = {item['packageID']: item['package'] for item in json.loads(args.examples.read_text())['examples']}
    catalog = json.loads((ROOT / 'public/cdn/catalog.json').read_text())
    approved = json.loads((ROOT / 'public/cdn/attributions.json').read_text())
    tracks = []
    clips = {}
    for room in sorted(catalog['rooms'], key=lambda r: r['id']):
        rid = room['id']
        sha = examples[rid]['sha256']
        credit = next(item for item in approved['items'] if item['packageID'] == rid)
        if credit['packageSHA256'] != sha:
            raise ValueError('Wrong Gallery revision for ' + rid)
        if not credit.get('excludedAudio'):
            continue
        path = args.library / sha[:2] / sha
        if digest(path.read_bytes()) != sha:
            raise ValueError('Gallery bytes changed for ' + rid)
        folder = 'catalog/spaces/' + rid + '/'
        with ZipFile(path) as z:
            spec = json.loads(z.read(folder+'space.json'))
            for s in (spec.get('sound') or {}).get('sources', []):
                if s['role'] != 'music':
                    continue
                clip, = s['clips']
                if Path(clip).name != clip or not clip.endswith('.m4a') or s['playback']['type'] != 'loop':
                    raise ValueError('Expect one local ALAC loop per Room')
                clips[folder+clip] = z.read(folder+clip)
                tracks.append(dict(room=rid, title=s['title'], gain=s['gain'], path=folder+clip,
                                   sha256=sha, bytes=path.stat().st_size))
    if len(tracks) != len(clips) or len(tracks) != 9:
        raise ValueError('Review the set of eligible music-bearing Rooms first')
    # Fixed entry metadata lets the app recognize the owner's local bundle
    # before passing any user-selected bytes to the archive or ALAC parser.
    from io import BytesIO
    buf = BytesIO()
    with ZipFile(buf, 'w', ZIP_STORED) as archive:
        for name, content in clips.items():
            entry = ZipInfo(name)
            entry.create_system = 3
            archive.writestr(entry, content)
    data = buf.getvalue()
    if dest:
        dest.write_bytes(data)
    INDEX.write_text(json.dumps(dict(tracks=tracks, bundle=dict(sha256=digest(data), bytes=len(data))),
                                indent=2, ensure_ascii=False)+'\n')


if __name__ == '__main__':
    main()

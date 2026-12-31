"""Export Locus' procedural Tropical Shallow Bay surf as a standalone asset."""
from pathlib import Path
import json
import hashlib
import argparse
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
from build_cdn import AssetStore, transcode_audio_m4a  # noqa: E402


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('output', type=Path)
    args = p.parse_args()
    with tempfile.TemporaryDirectory() as folder:
        script = Path(__file__).with_name('surf.py')
        subprocess.run([sys.executable, script, folder, '--layer', 'reef'], check=True)
        pcm = Path(folder, 'reef.wav').read_bytes()
        data = transcode_audio_m4a(pcm, '.wav')
    target = AssetStore(args.output).put_bytes('view-tropical-shallow-bay-reef', 'm4a', data)
    receipt = {
        'author': 'Locus',
        'modificationNotes': ('Tropical Shallow Bay uses an original procedural reef wash '
                              'with a stereo field of staggered break, sheet and drain. '
                              'Synthesized locally from seeded numerical noise without samples.'),
        'path': target, 'sha256': hashlib.sha256(data).hexdigest(),
        'bytes': len(data), 'pcmWaveSha256': hashlib.sha256(pcm).hexdigest(),
        'generatorSha256': hashlib.sha256(script.read_bytes()).hexdigest(),
    }
    (args.output / 'reef.json').write_text(json.dumps(receipt, indent=2) + '\n')


if __name__ == '__main__':
    main()

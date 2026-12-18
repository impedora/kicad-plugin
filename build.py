# Builds the KiCad Plugin and Content Manager package: dist/impedora-board-check-<version>.zip, laid out as
# the PCM expects (metadata.json, plugins/, resources/), and prints the repository entry for that version
# (download URL, sha256, sizes) to paste into the metadata merge request at gitlab.com/kicad/addons/metadata.
#   python3 kicad-plugin/build.py
import hashlib
import re
import json
import os
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
meta = json.load(open(os.path.join(HERE, 'metadata.json'), encoding='utf-8'))
version = meta['versions'][0]['version']
# KiCad's package schema (go.kicad.org/pcm/schemas/v1): KiCad refuses to read a package whose tags break it.
bad = [t for t in meta.get('tags', []) if not re.fullmatch(r'[a-z][-a-z0-9]{0,48}[a-z0-9]', t)]
assert not bad, f'tags KiCad will reject (lower case, digits and - only): {bad}'
os.makedirs(os.path.join(HERE, 'dist'), exist_ok=True)
out = os.path.join(HERE, 'dist', f'impedora-board-check-{version}.zip')
files = ['metadata.json', 'plugins/__init__.py', 'plugins/impedora_action.py', 'plugins/panel.py', 'plugins/handoff.py',
         'plugins/web/panel.html', 'plugins/web/panel.js', 'plugins/icon.png', 'resources/icon.png']
install = 0
# A fixed date and mode in every entry, so the same files always make the same zip and the same sha256.
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for f in files:
        data = open(os.path.join(HERE, f), 'rb').read()
        info = zipfile.ZipInfo(f, date_time=(1980, 1, 1, 0, 0, 0))
        info.external_attr = 0o644 << 16
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data, compresslevel=9)
        install += len(data)
data = open(out, 'rb').read()
entry = dict(meta['versions'][0], download_url=f'https://github.com/impedora/kicad-plugin/releases/download/v{version}/impedora-board-check-{version}.zip',
             download_sha256=hashlib.sha256(data).hexdigest(), download_size=len(data), install_size=install)
print(out)
print(json.dumps(entry, indent=2))

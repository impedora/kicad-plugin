# The hand-off page and the schematic files sent with a board that carries no pin names (KiCad 5).
# Needs only Python: python3 kicad-plugin/tests/test_handoff.py
import base64
import gzip
import importlib.util
import json
import os
import re
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location('handoff', os.path.join(HERE, '..', 'plugins', 'handoff.py'))
handoff = importlib.util.module_from_spec(spec)
spec.loader.exec_module(handoff)

problems = []


def expect(what, ok):
    print(('ok    ' if ok else 'FAIL  ') + what)
    if not ok:
        problems.append(what)


with tempfile.TemporaryDirectory() as d:
    os.makedirs(os.path.join(d, 'sheets'))
    files = {
        'board.kicad_pcb': '(kicad_pcb (version 20171130))',
        'board.sch': 'EESchema Schematic File Version 4\n$Sheet\nF1 "sheets/power.sch" 50\n$EndSheet\n',
        'board-cache.lib': 'EESchema-LIBRARY Version 2.4\n',
        'board.net': '(export (version D))',
        'notes.txt': 'not a schematic',
        os.path.join('sheets', 'power.sch'): 'EESchema Schematic File Version 4\n',
    }
    for name, text in files.items():
        with open(os.path.join(d, name), 'w', encoding='utf-8') as f:
            f.write(text)
    pcb = os.path.join(d, 'board.kicad_pcb')
    got = sorted(f['name'] for f in handoff.schematic_files(pcb, files['board.kicad_pcb']))
    expect(f'reads the sheets, the cache, the netlist and a sheet in a subfolder: {got}', got == ['board-cache.lib', 'board.net', 'board.sch', 'power.sch'])
    expect('sends nothing for a board that has pin names', handoff.schematic_files(pcb, '(pad "1" smd (pinfunction "VDD"))') == [])
    expect('sends nothing for a board never saved', handoff.schematic_files('', '(kicad_pcb)') == [])
    page = handoff.build_page(files['board.kicad_pcb'], 'board.kicad_pcb', sch=handoff.schematic_files(pcb, files['board.kicad_pcb']))
    data = json.loads(gzip.decompress(base64.b64decode(re.search(r"'([A-Za-z0-9+/=]{40,})'|\"([A-Za-z0-9+/=]{40,})\"", page).group(0)[1:-1])))
    expect('the hand-off page carries them', len(data['sch']) == 4 and 'sch: board.sch' in page)

print('Hand-off check ' + ('passed' if not problems else f'failed: {len(problems)} problems'))
sys.exit(1 if problems else 0)

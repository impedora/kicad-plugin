# The page that hands a board from KiCad to Impedora Board check, inside the browser.
#
# The plugin writes this page to the computer's temp folder and opens it. It holds the board (gzip, base64)
# and, on a click, opens impedora.com/board-check/?from=kicad and passes the board to it with postMessage.
# Nothing is uploaded: the board goes from this page to the Board check tab within the browser. Plain
# Python, no KiCad imports, so it can be tested on its own (test_handoff.py).
import base64
import gzip
import html
import json
import os
import re
import tempfile

SITE = os.environ.get('IMPEDORA_URL', 'https://impedora.com').rstrip('/')

PAGE = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Impedora Board check: {name_html}</title>
<style>
  :root {{ color-scheme: light dark; --paper: #f4f5f0; --panel: #fbfcf9; --ink: #13261f; --ink-2: #48544e; --line: #2b3d35; --mask: #1f6b4f; }}
  @media (prefers-color-scheme: dark) {{ :root {{ --paper: #161d1a; --panel: #1d2622; --ink: #e8efe9; --ink-2: #a9b6ae; --line: #80998d; --mask: #3d9b74; }} }}
  body {{ margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--paper); color: var(--ink); font: 16px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif; }}
  main {{ width: min(30rem, calc(100vw - 2rem)); padding: 28px; background: var(--panel); border: 1px solid var(--line); box-shadow: 4px 4px 0 color-mix(in srgb, var(--line) 25%, transparent); }}
  .brand {{ font-weight: 600; letter-spacing: .01em; color: var(--ink-2); margin: 0 0 16px; }}
  h1 {{ font-size: 1.35rem; margin: 0 0 4px; overflow-wrap: anywhere; }}
  p {{ margin: 0 0 16px; color: var(--ink-2); }}
  button {{ font: inherit; font-weight: 600; padding: 12px 20px; border: 1px solid var(--mask); background: var(--mask); color: #fff; cursor: pointer; width: 100%; }}
  button:disabled {{ opacity: .6; cursor: default; }}
  #state {{ margin: 14px 0 0; font-size: .9rem; min-height: 1.4em; }}
  small {{ display: block; margin-top: 18px; color: var(--ink-2); font-size: .8rem; }}
</style>
</head>
<body>
<main>
  <p class="brand">Impedora Board check</p>
  <h1>{name_html}</h1>
  <p>{size_html} from KiCad{pro_html}. Ready to check impedance, return paths, via stubs and first-board mistakes.</p>
  <button id="go" disabled>Reading the board…</button>
  <p id="state" role="status"></p>
  <small>The board goes from this page to the Board check tab inside your browser. It is not uploaded anywhere. This page is a file in your computer's temp folder.</small>
</main>
<script>
const SITE = {site_json};
const NAME = {name_json};
const DATA = "{data}";
const go = document.getElementById('go'), state = document.getElementById('state');
let board = null;
(async () => {{
  try {{
    const bytes = Uint8Array.from(atob(DATA), (c) => c.charCodeAt(0));
    const text = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    board = JSON.parse(text);
    go.disabled = false; go.textContent = 'Check this board';
  }} catch (e) {{
    go.textContent = 'Could not read the board'; state.textContent = 'This browser could not unpack it (' + e + '). Open impedora.com/board-check and drop the .kicad_pcb instead.';
  }}
}})();
go.addEventListener('click', () => {{
  if (!board) return;
  const tab = window.open(SITE + '/board-check/?from=kicad', '_blank');
  if (!tab) {{ state.textContent = 'The browser blocked the new tab. Allow pop-ups for this page and click again.'; return; }}
  state.textContent = 'Opening Board check…';
  // Answer every time the tab asks, so reloading the Board check tab gets the board again.
  window.addEventListener('message', (e) => {{
    if (e.source !== tab || e.origin !== SITE || !e.data || e.data.type !== 'impedora-ready') return;
    tab.postMessage({{ type: 'impedora-board', name: NAME, pcb: board.pcb, pro: board.pro, ignores: board.ignores, sch: board.sch }}, SITE);
    state.textContent = 'Sent to Board check. Keep this tab open if you want to reload the check there.';
  }});
}});
</script>
</body>
</html>
"""


def schematic_files(path, pcb_text):
    """The schematic next to a board that carries no pin names (a KiCad 5 board): its sheets, symbol cache and
    project libraries, and the netlist named after the board, for Board check to read pin names from."""
    if not path or 'pinfunction' in pcb_text:
        return []
    folder = os.path.dirname(path)
    out, seen, total = [], set(), [0]

    def add(p):
        p = os.path.normpath(p)
        if p in seen or len(out) >= 400:
            return
        seen.add(p)
        try:
            if not os.path.isfile(p) or os.path.getsize(p) > 50e6 or total[0] > 80e6:
                return
            with open(p, encoding='utf-8', errors='replace') as f:
                text = f.read()
        except OSError:
            return
        total[0] += len(text)
        out.append({'name': os.path.basename(p), 'text': text})
        if p.lower().endswith(('.sch', '.kicad_sch')):
            for m in re.finditer(r'"([^"\n]+\.(?:kicad_sch|sch))"', text, re.I):
                add(os.path.join(os.path.dirname(p), m.group(1)))

    try:
        names = sorted(os.listdir(folder))
    except OSError:
        return []
    for n in names:
        if n.lower().endswith(('.sch', '.kicad_sch', '.lib')):
            add(os.path.join(folder, n))
    add(os.path.splitext(path)[0] + '.net')
    return out


def _size(n):
    return f'{n / 1e6:.1f} MB' if n >= 1e6 else f'{max(1, round(n / 1e3))} kB'


def build_page(pcb_text, name, pro_text=None, site=SITE, ignores=None, sch=None):
    """The hand-off page for one board: its text (and the project file's, for netclass targets; the schematic's,
    for pin names on a KiCad 5 board), gzip and base64."""
    data = base64.b64encode(gzip.compress(json.dumps({'pcb': pcb_text, 'pro': pro_text, 'ignores': ignores, 'sch': sch or None}).encode('utf-8'), 6)).decode('ascii')
    # json.dumps for values inside <script>, with "</" broken up so a name can never close the tag.
    js = lambda v: json.dumps(v).replace('</', '<\\/')
    return PAGE.format(
        name_html=html.escape(name), name_json=js(name), site_json=js(site.rstrip('/')), data=data,
        size_html=html.escape(_size(len(pcb_text.encode('utf-8')))),
        pro_html=' with its project file (netclass targets)' if pro_text else '',
    )


def write_page(pcb_text, name, pro_text=None, site=SITE, ignores=None, sch=None):
    """Write the hand-off page to the temp folder (one file, replaced each time) and return its path."""
    path = os.path.join(tempfile.gettempdir(), 'impedora-board-check.html')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(build_page(pcb_text, name, pro_text, site, ignores, sch))
    return path

# The plugin's window on a real board, the way KiCad runs it: a finding about a part lights that part
# (not every pad of its supply), Copy puts the results on the clipboard, F5 checks again, and the window
# opens where it was left. Needs KiCad 7+'s pcbnew and wxPython with wx.html2, and a display.
#   xvfb-run -a python3 tests/test_real_board.py path/to/board.kicad_pcb [path/to/unpacked/plugin]
import os
import sys
import time

import shutil
import tempfile

# A copy in a temp folder: the window writes <board>.impedora.json next to the board.
_src = os.path.abspath(sys.argv[1])
BOARD = os.path.join(tempfile.mkdtemp(prefix='impedora-real-'), os.path.basename(_src))
shutil.copy(_src, BOARD)
if os.path.exists(_src[:-len('.kicad_pcb')] + '.kicad_pro'):
    shutil.copy(_src[:-len('.kicad_pcb')] + '.kicad_pro', BOARD[:-len('.kicad_pcb')] + '.kicad_pro')
# And the schematic beside it, which the window reads pin names from when the board has none (KiCad 5).
for _n in os.listdir(os.path.dirname(_src)):
    if _n.lower().endswith(('.sch', '.kicad_sch', '.lib', '.net')):
        shutil.copy(os.path.join(os.path.dirname(_src), _n), os.path.join(os.path.dirname(BOARD), _n))
ROOT = os.path.abspath(sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, ROOT)

import pcbnew  # noqa: E402
import webbrowser  # noqa: E402
import wx  # noqa: E402

webbrowser.open = lambda url, *a, **k: True
board = pcbnew.LoadBoard(BOARD)
pcbnew.GetBoard = lambda: board
pcbnew.Refresh = lambda: None
focused = []
real_focus = getattr(pcbnew, 'FocusOnItem', None)
pcbnew.FocusOnItem = lambda item, *a: focused.append(item)

from plugins import panel  # noqa: E402
from plugins.impedora_action import ImpedoraBoardCheck  # noqa: E402

app = wx.App()
wx.Config('ImpedoraBoardCheck').DeleteAll()
editor = wx.Frame(None, title='PCB Editor', name='PcbFrame', size=(1400, 900), pos=(0, 0))
editor.Show()
problems = []
t0 = time.time()
ImpedoraBoardCheck().Run()
w = panel._window


def js(code):
    r = w.view.RunScript(code)
    return r[1] if isinstance(r, tuple) and r[0] else None


def expect(what, ok):
    print(('ok   ' if ok else 'FAIL ') + what, flush=True)
    if not ok:
        problems.append(what)


def bright_refs():
    return sorted(fp.GetReference() for fp in board.GetFootprints() if fp.IsBrightened())


def bright_tracks():
    return sum(1 for t in board.GetTracks() if t.IsBrightened())


state = {}


def wait_checked(then, tries=240):
    say = js("document.querySelector('.say') ? document.querySelector('.say').textContent : ''")
    if say:
        then(say)
    elif tries:
        wx.CallLater(500, wait_checked, then, tries - 1)
    else:
        expect('the checks finished', False)
        finish()


def step1(say):
    expect(f'checked {os.path.basename(BOARD)} in {time.time() - t0:.1f} s: {say} ({js("document.querySelector(\'.sub\').textContent")})', True)
    # A finding about a part: decoupling, a crystal, a regulator, ...
    idx = js("""(function(){var li=[].slice.call(document.querySelectorAll('li.fail,li.warn,li.info'));
      for (var i=0;i<li.length;i++){var r=li[i].querySelector('.rule').textContent; var b=li[i].querySelector('[data-pick]');
        if (b && /Decoupling|Crystals|Regulators|ESD|Thermal|USB-C|Chip pins|I2C/.test(r)) return b.dataset.pick + '|' + r + '|' + b.textContent;}
      return '';})()""")
    state['part'] = idx
    if idx:
        js(f"document.querySelector('[data-pick=\"{idx.split('|')[0]}\"]').click()")
    wx.CallLater(1500, step2)


def step2():
    if state['part']:
        title = state['part'].split('|', 2)[2]
        refs = bright_refs()
        # The first part the finding names: its title starts with it, or (a note about several) its detail lists them.
        import re
        first = title.split()[0].rstrip(':,')
        if not re.match(r'^[A-Z]+\d+$', first):
            detail = js(f"(function(){{var b=document.querySelector('[data-pick=\"{state['part'].split('|')[0]}\"]');var li=b&&b.closest('li');var d=li&&li.querySelector('p');return d?d.textContent:'';}})()")
            m = re.search(r'\b([A-Z]+\d+)\b', detail or '')
            first = m.group(1) if m else first
        expect(f'a part finding lights the parts it names: "{title[:60]}" -> {refs}, tracks {bright_tracks()}', first in refs and bright_tracks() == 0)
        expect('and scrolls to the part it is about', bool(focused) and isinstance(focused[-1], pcbnew.FOOTPRINT) and focused[-1].GetReference() == first)
    else:
        print('     (no part finding on this board)')
    # A finding about signals, if any: its nets' tracks.
    sig = js("""(function(){var li=[].slice.call(document.querySelectorAll('li.fail,li.warn,li.info'));
      for (var i=0;i<li.length;i++){var r=li[i].querySelector('.rule').textContent; var b=li[i].querySelector('[data-pick]');
        if (b && /Impedance|Length|Via stubs|Return|Reference plane|Crosstalk|Pair coupling|Lane skew/.test(r)) return b.dataset.pick;}
      return '';})()""")
    state['sig'] = sig
    if sig:
        js(f"document.querySelector('[data-pick=\"{sig}\"]').click()")
    wx.CallLater(1500, step3)


def step3():
    if state['sig']:
        # A board with no tracks yet (placed, not routed) has nothing to light.
        expect(f'a signal finding lights its tracks ({bright_tracks()})', bright_tracks() > 0 or not len(pcbnew.GetBoard().GetTracks()))
    js("document.querySelector('[data-do=copy]').click()")
    wx.CallLater(1000, step4)


def step4():
    text = ''
    if wx.TheClipboard.Open():
        d = wx.TextDataObject()
        if wx.TheClipboard.GetData(d):
            text = d.GetText()
        wx.TheClipboard.Close()
    expect(f'Copy puts the results on the clipboard ({len(text.splitlines())} lines)', text.startswith('Impedora Board check: ') and 'impedora.com' in text)
    # Check it on a fab's stackup: the list offers this layer count's, the choice is saved next to the board.
    opts = js("Array.from(document.querySelectorAll('[data-stackup] option')).map(function(o){return o.value}).filter(Boolean).join('|')") or ''
    state['fab'] = opts.split('|')[0] if opts else ''
    layers = board.GetCopperLayerCount()
    # Fab presets are 2, 4 and 6 layers: a 10-layer board gets no list.
    expect(f'the stackup list offers this board\'s fabs ({len(opts.split("|")) if opts else 0} for {layers} layers)', bool(opts) == (layers in (2, 4, 6)))
    if state['fab']:
        js("document.querySelector('.say').textContent = ''")
        js(f"var s=document.querySelector('[data-stackup]'); s.value={state['fab']!r}; s.dispatchEvent(new Event('change', {{bubbles: true}}))")
        wx.CallLater(800, lambda: wait_checked(step4b))
    else:
        step4b('')


def step4b(say):
    if state['fab']:
        import json
        path = BOARD[:-len('.kicad_pcb')] + '.impedora.json'
        saved = json.load(open(path)).get('stackup') if os.path.exists(path) else None
        shown = js("document.querySelector('[data-stackup]').value")
        warn = js("document.querySelector('.warnings') ? document.querySelector('.warnings').textContent : ''") or ''
        expect(f'checked on {state["fab"]}: {say}', saved == state['fab'] and shown == state['fab'] and 'as chosen' in warn)
    w.SetPosition((222, 111))
    w.SetSize(420, 640)
    js("document.querySelector('.say').textContent = ''")
    js("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'F5'}))")
    wx.CallLater(800, lambda: wait_checked(step5))


def step5(say):
    expect(f'F5 checks again, still on the chosen stackup: {say}', not state['fab'] or js("document.querySelector('[data-stackup]').value") == state['fab'])
    w.Close()
    wx.CallLater(800, step6)


def step6():
    ImpedoraBoardCheck().Run()
    w2 = panel._window
    pos, size = tuple(w2.GetPosition()), tuple(w2.GetSize())
    expect(f'the window opens where it was left {pos} {size}', abs(pos[0] - 222) < 40 and abs(pos[1] - 111) < 60 and size[0] == 420)
    finish()


def finish():
    wx.Config('ImpedoraBoardCheck').DeleteAll()
    print('Real board check ' + ('passed' if not problems else f'failed: {len(problems)} problems'), flush=True)
    os._exit(1 if problems else 0)


wx.CallLater(1500, lambda: wait_checked(step1))
app.MainLoop()

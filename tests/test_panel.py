# Runs the plugin's window in a real wx web view, the way KiCad does, on a board made with KiCad's own
# Python module: the checks run, a finding highlights its nets and zooms to them, Esc clears, Check again
# re-reads the board, links and Full report go to the browser, and on a panel the right copy's part lights
# up. Needs KiCad 7+'s pcbnew and wxPython with wx.html2 in the same Python, and a display (on Linux:
# xvfb-run -a python3 tests/test_panel.py).
#   python3 tests/test_panel.py [path/to/unpacked/plugin]
import os
import sys
import tempfile

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..'))
sys.path.insert(0, ROOT)

import pcbnew  # noqa: E402
import webbrowser  # noqa: E402
import wx  # noqa: E402

opened = []
webbrowser.open = lambda url, *a, **k: opened.append(url) or True


def make_board():
    """A USB pair over no plane, its halves 12 mm apart in length: two findings to check."""
    b = pcbnew.BOARD()
    nets = {}
    for n in ('USB_D+', 'USB_D-'):
        nets[n] = pcbnew.NETINFO_ITEM(b, n)
        b.Add(nets[n])
    for n, x1, y1, x2, y2 in (('USB_D+', 100, 100, 130, 100), ('USB_D-', 100, 100.6, 128, 100.6), ('USB_D+', 130, 100, 140, 100)):
        t = pcbnew.PCB_TRACK(b)
        t.SetStart(pcbnew.VECTOR2I(pcbnew.FromMM(x1), pcbnew.FromMM(y1)))
        t.SetEnd(pcbnew.VECTOR2I(pcbnew.FromMM(x2), pcbnew.FromMM(y2)))
        t.SetWidth(pcbnew.FromMM(0.4))
        t.SetLayer(pcbnew.F_Cu)
        t.SetNet(nets[n])
        b.Add(t)
    path = os.path.join(tempfile.mkdtemp(prefix='impedora-test-'), 'usb.kicad_pcb')
    pcbnew.SaveBoard(path, b)
    return pcbnew.LoadBoard(path)


board = make_board()
pcbnew.GetBoard = lambda: board
pcbnew.Refresh = lambda: None
focused = []
pcbnew.FocusOnItem = lambda item, *a: focused.append(item)

from plugins import panel  # noqa: E402
from plugins.impedora_action import ImpedoraBoardCheck  # noqa: E402

app = wx.App()
editor = wx.Frame(None, title='PCB Editor', name='PcbFrame', size=(1200, 800))
editor.Show()
assert panel.available(), 'this wxPython has no usable web view'
ImpedoraBoardCheck().Run()
w = panel._window
problems = []


def js(code):
    r = w.view.RunScript(code)
    return r[1] if isinstance(r, tuple) and r[0] else None


SAY = "document.querySelector('.say') ? document.querySelector('.say').textContent : ''"
SUB = "document.querySelector('.sub') ? document.querySelector('.sub').textContent : ''"


def ignored_keys():
    path = board.GetFileName()[:-len('.kicad_pcb')] + '.impedora.json'
    if not os.path.exists(path):
        return -1
    import json
    return len(json.load(open(path)).get('ignore', []))


def bright():
    return sum(1 for t in board.GetTracks() if t.IsBrightened())


def expect(what, ok):
    print(('ok   ' if ok else 'FAIL ') + what, flush=True)
    if not ok:
        problems.append(what)


def lit_on_a_panel(x):
    """Where C1 lights up on a panel of two boards, when the finding is at x mm."""
    b = pcbnew.BOARD()
    for mm in (0, 50):
        fp = pcbnew.FOOTPRINT(b)
        fp.SetReference('C1')
        fp.SetPosition(pcbnew.VECTOR2I(pcbnew.FromMM(mm), 0))
        b.Add(fp)
    panel.show(b, [], {'x': x, 'y': 0}, ['C1'], True)
    del focused[:]
    return [round(pcbnew.ToMM(fp.GetPosition().x)) for fp in b.GetFootprints() if fp.IsBrightened()]


expect('on a panel, the part on the finding\'s own copy lights up', lit_on_a_panel(1) == [0] and lit_on_a_panel(49) == [50])

steps = [
    lambda: (expect('the checks ran: ' + str(js("document.querySelector('.say') && document.querySelector('.say').textContent")),
                    js("document.querySelector('.say') && document.querySelector('.say').textContent") == '2 to check'),
             js("document.querySelector('[data-pick]').click()")),
    lambda: (expect(f'a finding highlights its nets ({bright()} tracks) and zooms ({len(focused)})', bright() == 3 and len(focused) == 1),
             js("document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape'}))")),
    lambda: (expect('Esc clears the highlight', bright() == 0),
             js("location.href = 'impedora:' + encodeURIComponent(JSON.stringify({do: 'show', nets: ['USB_D-']}))")),
    lambda: (expect('the navigation fallback highlights too', bright() == 1),
             js("document.querySelector('a[data-link]').click()"), js("document.querySelector('[data-do=full]').click()")),
    lambda: (expect('links and Full report open the browser', any(u.startswith('https://impedora.com') for u in opened) and any(u.startswith('file:') for u in opened)),
             js("document.querySelector('[data-do=again]').click()")),
    lambda: (expect('Check again re-reads the board', js("document.querySelector('.say') && document.querySelector('.say').textContent") == '2 to check' and bright() == 0),
             js("document.querySelector('[data-ignore]').click()")),
    lambda: (expect(f'Ignore takes it out of the verdict: {js(SAY)}', js(SAY) == '1 to check'),
             expect('and saves it next to the board', ignored_keys() == 1),
             js("document.querySelector('[data-do=again]').click()")),
    lambda: (expect(f'Check again keeps it ignored: {js(SAY)} ({js(SUB)})', js(SAY) == '1 to check' and 'ignored' in (js(SUB) or '')),
             js("document.querySelector('[data-restore]').click()")),
    lambda: (expect(f'Check it again brings it back: {js(SAY)}', js(SAY) == '2 to check' and ignored_keys() == 0),
             js("document.querySelector('[data-wrong]').click()")),
    lambda: (expect('Wrong? opens an issue with the rule only, no board names', any(u.startswith('https://github.com/impedora/board-check/issues/new?') and 'Wrong+finding' in u for u in opened) and not any('USB_D' in u for u in opened if 'issues/new' in u)),
             w.Close()),
    lambda: expect('closing the window clears it', not panel._window),
]


def run(i=0):
    try:
        steps[i]()
    except Exception as e:
        expect(f'step {i + 1}: {e}', False)
    if i + 1 < len(steps):
        wx.CallLater(2500, run, i + 1)
    else:
        print('Plugin window check ' + ('passed' if not problems else f'failed: {len(problems)} problems'), flush=True)
        os._exit(1 if problems else 0)


wx.CallLater(5000, run)
app.MainLoop()

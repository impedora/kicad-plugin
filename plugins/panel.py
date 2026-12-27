# Board check inside KiCad: a window beside the PCB editor with a web view that runs the checks
# (web/panel.js, built from Impedora's src/kicad/panel.ts) on the board as it is in the editor. Nothing is
# sent anywhere. Picking a finding highlights its nets in the editor and, where KiCad's API can
# (FocusOnItem, KiCad 8 and later), scrolls to them when they are off screen. KiCad's Python API cannot zoom.
import json
import os
import tempfile
import webbrowser

import pcbnew
import wx

from .handoff import schematic_files

try:
    import wx.html2 as webview
except Exception:  # KiCad built without wxWebView (some Linux packages): the plugin opens the browser instead.
    webview = None

HERE = os.path.dirname(os.path.abspath(__file__))
TITLE = 'Impedora Board check'
_window = None


def _backend():
    """The web view backend to use, or None when this KiCad has none that runs modern JavaScript."""
    if webview is None:
        return None
    edge = getattr(webview, 'WebViewBackendEdge', None)
    if edge is not None and webview.WebView.IsBackendAvailable(edge):
        return edge
    if wx.Platform == '__WXMSW__':
        return None  # Only Internet Explorer is left on Windows: too old for the checks.
    default = webview.WebViewBackendDefault
    try:
        if not webview.WebView.IsBackendAvailable(default):
            return None
    except Exception:
        pass
    return default


def available():
    return _backend() is not None


def build_page(pcb, name, pro=None, zoom=True, ignores=None, can_save=True, sch=None):
    """The panel's page: the template, the bundled checks, the board and its ignored findings, in one file."""
    with open(os.path.join(HERE, 'web', 'panel.html'), encoding='utf-8') as f:
        page = f.read()
    with open(os.path.join(HERE, 'web', 'panel.js'), encoding='utf-8') as f:
        script = f.read().replace('</script', '<\\/script')
    data = json.dumps({'name': name, 'pcb': pcb, 'pro': pro, 'zoom': zoom, 'ignores': ignores, 'canSave': can_save, 'sch': sch or None}).replace('</', '<\\/')
    return page.replace('/*BOARD*/', data, 1).replace('/*SCRIPT*/', script, 1)


def _pcb_frame():
    for w in wx.GetTopLevelWindows():
        if w.GetName() == 'PcbFrame':
            return w
    return wx.GetActiveWindow()


# ---- Highlighting in the editor ----

def _items(board):
    for t in board.GetTracks():
        yield t
    for fp in board.GetFootprints():
        yield fp
        for p in fp.Pads():
            yield p


def clear(board):
    for it in _items(board):
        if it.IsBrightened():
            it.ClearBrightened()


def _mm(v):
    return pcbnew.ToMM(v)


def _distance(item, at):
    try:
        c = item.GetPosition() if isinstance(item, (pcbnew.PAD, pcbnew.FOOTPRINT)) else item.GetCenter()
    except Exception:
        c = item.GetPosition()
    return (_mm(c.x) - at['x']) ** 2 + (_mm(c.y) - at['y']) ** 2


def show(board, nets, at=None, refs=None, parts=False):
    """Brighten what a finding is about and scroll to it if it is off screen. A finding about parts (a
    capacitor too far, a missing pull-up) lights the parts it names and their pads on its nets; a finding
    about signals lights its nets' tracks, vias and pads. A finding with neither: the footprint at its place."""
    clear(board)
    names = set(nets or [])
    named = [r for r in (refs or [])]
    hit = []
    # A panel holds several parts of one name, one on each copy of the board: take the one at the finding's place.
    same = {}
    for fp in board.GetFootprints():
        same.setdefault(fp.GetReference(), []).append(fp)
    fps = {r: min(l, key=lambda f: _distance(f, at)) if at else l[0] for r, l in same.items()}
    if parts and named:
        for r in named:
            fp = fps.get(r)
            if fp is None:
                continue
            fp.SetBrightened()
            hit.append(fp)
            for p in fp.Pads():
                if p.GetNetname() in names:
                    p.SetBrightened()
    elif names:
        for it in _items(board):
            if isinstance(it, pcbnew.FOOTPRINT):
                continue
            try:
                if it.GetNetname() in names:
                    it.SetBrightened()
                    hit.append(it)
            except Exception:
                pass
        for r in named:
            if r in fps:
                fps[r].SetBrightened()
    elif named:
        for r in named:
            if r in fps:
                fps[r].SetBrightened()
                hit.append(fps[r])
    elif at and fps:
        fp = min(fps.values(), key=lambda f: _distance(f, at))
        fp.SetBrightened()
        hit.append(fp)
    target = None
    if hit:
        target = hit[0] if (parts and named) or not at else min(hit, key=lambda i: _distance(i, at))
    focus = getattr(pcbnew, 'FocusOnItem', None)
    if target is not None and focus is not None:
        try:
            focus(target)
        except Exception:
            pass
    pcbnew.Refresh()
    return len(hit)


def can_zoom():
    return hasattr(pcbnew, 'FocusOnItem')


# ---- Ignored findings: <board>.impedora.json next to the board (src/boardcheck/ignore.ts) ----

ABOUT = ('Board check settings for this board (impedora.com/board-check): the fab stackup it is checked on, '
         'and the findings accepted. Delete an entry to check it again.')


def ignore_path(board_path):
    return board_path[:-len('.kicad_pcb')] + '.impedora.json' if board_path.lower().endswith('.kicad_pcb') else ''


def read_settings(path):
    """The file's stackup and ignore list ({} when there is none or it cannot be read)."""
    try:
        with open(path, encoding='utf-8') as f:
            j = json.load(f)
        return j if isinstance(j, dict) else {}
    except Exception:
        return {}


def read_ignores(path):
    return [e for e in read_settings(path).get('ignore', []) if isinstance(e, dict) and isinstance(e.get('key'), str)]


def write_settings(path, stackup, entries):
    """The file in the same form the command line and the site write: sorted, one entry per key."""
    by = {}
    for e in entries:
        by[e['key']] = e
    body = {'impedora': 1, 'about': ABOUT}
    if stackup:
        body['stackup'] = stackup
    body['ignore'] = [by[k] for k in sorted(by)]
    with open(path, 'w', encoding='utf-8') as f:
        f.write(json.dumps(body, indent=2, ensure_ascii=False) + '\n')


# ---- The window ----

class Panel(wx.Frame):
    def __init__(self, parent, read_board, open_full):
        style = wx.DEFAULT_FRAME_STYLE | wx.FRAME_FLOAT_ON_PARENT
        super().__init__(parent, title=TITLE, style=style, name='ImpedoraBoardCheck')
        self.read_board = read_board
        self.open_full = open_full
        self.page = os.path.join(tempfile.gettempdir(), 'impedora-board-check-panel.html')
        self.view = webview.WebView.New(self, backend=_backend())
        handler = False
        try:
            handler = self.view.AddScriptMessageHandler('impedora')
        except Exception:
            pass
        if handler:
            self.view.Bind(webview.EVT_WEBVIEW_SCRIPT_MESSAGE_RECEIVED, lambda e: self.on_message(e.GetString()))
        self.view.Bind(webview.EVT_WEBVIEW_NAVIGATING, self.on_navigating)
        self.view.Bind(webview.EVT_WEBVIEW_NEWWINDOW, self.on_new_window)
        self.Bind(wx.EVT_CLOSE, self.on_close)
        self.place(parent)
        self.Bind(wx.EVT_MOVE, self.remember)
        self.Bind(wx.EVT_SIZE, self.remember)

    def place(self, parent):
        cfg = wx.Config('ImpedoraBoardCheck')
        if cfg.HasEntry('w'):
            x, y, w, h = (cfg.ReadInt(k) for k in ('x', 'y', 'w', 'h'))
            # Only where a screen still is (a laptop off its second monitor).
            if w >= 300 and h >= 300 and wx.Display.GetFromPoint(wx.Point(x + 40, y + 20)) != wx.NOT_FOUND:
                self.SetSize(w, h)
                self.SetPosition((x, y))
                self.SetMinSize((340, 360))
                return
        if parent:
            px, py = parent.GetPosition()
            pw, ph = parent.GetSize()
            w, h = min(460, max(360, pw // 3)), max(480, int(ph * 0.85))
            self.SetSize(w, h)
            self.SetPosition((px + pw - w - 24, py + (ph - h) // 2))
        else:
            self.SetSize(440, 720)
        self.SetMinSize((340, 360))

    def remember(self, e):
        e.Skip()
        if self.IsIconized() or self.IsMaximized():
            return
        cfg = wx.Config('ImpedoraBoardCheck')
        (x, y), (w, h) = self.GetPosition(), self.GetSize()
        for k, v in (('x', x), ('y', y), ('w', w), ('h', h)):
            cfg.WriteInt(k, v)

    def check(self):
        """Read the board as it is in the editor and load it into the page."""
        try:
            pcb, name, pro, path = self.read_board()
        except Exception as e:
            wx.MessageBox(f'Could not read the board: {e}\n\nSave it (Ctrl+S) and try again.', TITLE, wx.OK | wx.ICON_ERROR, self)
            return
        self.ignore_file = ignore_path(path) if path else ''
        ignores = None
        if self.ignore_file and os.path.exists(self.ignore_file):
            with open(self.ignore_file, encoding='utf-8') as f:
                ignores = f.read()
        with open(self.page, 'w', encoding='utf-8') as f:
            f.write(build_page(pcb, name, pro, can_zoom(), ignores, bool(self.ignore_file), schematic_files(path, pcb)))
        self.view.LoadURL(pathlib_uri(self.page))

    def on_message(self, text):
        try:
            m = json.loads(text)
        except Exception:
            return
        what = m.get('do')
        board = pcbnew.GetBoard()
        if what == 'show':
            show(board, m.get('nets'), m.get('at'), m.get('refs'), bool(m.get('parts')))
        elif what == 'clear':
            clear(board)
            pcbnew.Refresh()
        elif what == 'again':
            clear(board)
            wx.CallAfter(self.check)
        elif what == 'full':
            self.open_full()
        elif what in ('ignore', 'unignore', 'stackup'):
            if not getattr(self, 'ignore_file', ''):
                return
            settings = read_settings(self.ignore_file)
            stackup = settings.get('stackup') if isinstance(settings.get('stackup'), str) else None
            entries = read_ignores(self.ignore_file)
            if what == 'stackup':
                stackup = str(m.get('name') or '') or None
            else:
                entries = [e for e in entries if e.get('key') != m.get('key')]
            if what == 'ignore':
                import datetime
                entries.append({'key': str(m.get('key')), 'title': str(m.get('title', '')), 'date': datetime.date.today().isoformat()})
            # Nothing chosen and nothing ignored: leave no file behind that was never there.
            if not stackup and not entries and not os.path.exists(self.ignore_file):
                return
            try:
                write_settings(self.ignore_file, stackup, entries)
            except Exception as e:
                wx.MessageBox(f'Could not save {os.path.basename(self.ignore_file)}: {e}', TITLE, wx.OK | wx.ICON_WARNING, self)
        elif what == 'copy':
            text = str(m.get('text', ''))
            if text and wx.TheClipboard.Open():
                try:
                    wx.TheClipboard.SetData(wx.TextDataObject(text))
                    wx.TheClipboard.Flush()
                finally:
                    wx.TheClipboard.Close()
        elif what == 'link':
            url = str(m.get('url', ''))
            if url.startswith('https://'):
                webbrowser.open(url)

    def on_navigating(self, e):
        url = e.GetURL()
        if url.startswith('impedora:'):
            e.Veto()
            from urllib.parse import unquote
            wx.CallAfter(self.on_message, unquote(url[len('impedora:'):]))
        elif url.startswith('http://') or url.startswith('https://'):
            e.Veto()
            webbrowser.open(url)

    def on_new_window(self, e):
        url = e.GetURL()
        if url.startswith('https://'):
            webbrowser.open(url)

    def on_close(self, e):
        global _window
        try:
            clear(pcbnew.GetBoard())
            pcbnew.Refresh()
        except Exception:
            pass
        _window = None
        e.Skip()


def pathlib_uri(path):
    import pathlib
    return pathlib.Path(path).as_uri()


def open_panel(read_board, open_full):
    """Show the window (one per KiCad), checking the board as it is now."""
    global _window
    if not _window:  # None, or closed with the PCB editor (a deleted wx window is falsy)
        _window = Panel(_pcb_frame(), read_board, open_full)
    _window.check()
    _window.Show()
    _window.Raise()
    return _window

# Board check inside KiCad: a window beside the PCB editor with a web view that runs the checks
# (web/panel.js, built from Impedora's src/kicad/panel.ts) on the board as it is in the editor. Nothing is
# sent anywhere. Picking a finding highlights its nets in the editor and, where KiCad's API can
# (KiCad 8 and later), brings them into view.
import json
import os
import tempfile
import webbrowser

import pcbnew
import wx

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


def build_page(pcb, name, pro=None, zoom=True):
    """The panel's page: the template, the bundled checks and the board, in one file."""
    with open(os.path.join(HERE, 'web', 'panel.html'), encoding='utf-8') as f:
        page = f.read()
    with open(os.path.join(HERE, 'web', 'panel.js'), encoding='utf-8') as f:
        script = f.read().replace('</script', '<\\/script')
    data = json.dumps({'name': name, 'pcb': pcb, 'pro': pro, 'zoom': zoom}).replace('</', '<\\/')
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


def show(board, nets, at=None):
    """Brighten a finding's nets (tracks, vias and pads); bring the item nearest its place into view."""
    clear(board)
    names = set(nets or [])
    hit = []
    if names:
        for it in _items(board):
            if isinstance(it, pcbnew.FOOTPRINT):
                continue
            try:
                if it.GetNetname() in names:
                    it.SetBrightened()
                    hit.append(it)
            except Exception:
                pass
    elif at:
        # A finding about a part, with no nets: the footprint at its place.
        fps = list(board.GetFootprints())
        if fps:
            fp = min(fps, key=lambda f: _distance(f, at))
            fp.SetBrightened()
            hit.append(fp)
    target = None
    if hit:
        target = min(hit, key=lambda i: _distance(i, at)) if at else hit[0]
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

    def place(self, parent):
        if parent:
            px, py = parent.GetPosition()
            pw, ph = parent.GetSize()
            w, h = min(460, max(360, pw // 3)), max(480, int(ph * 0.85))
            self.SetSize(w, h)
            self.SetPosition((px + pw - w - 24, py + (ph - h) // 2))
        else:
            self.SetSize(440, 720)
        self.SetMinSize((340, 360))

    def check(self):
        """Read the board as it is in the editor and load it into the page."""
        try:
            pcb, name, pro = self.read_board()
        except Exception as e:
            wx.MessageBox(f'Could not read the board: {e}\n\nSave it (Ctrl+S) and try again.', TITLE, wx.OK | wx.ICON_ERROR, self)
            return
        with open(self.page, 'w', encoding='utf-8') as f:
            f.write(build_page(pcb, name, pro, can_zoom()))
        self.view.LoadURL(pathlib_uri(self.page))

    def on_message(self, text):
        try:
            m = json.loads(text)
        except Exception:
            return
        what = m.get('do')
        board = pcbnew.GetBoard()
        if what == 'show':
            show(board, m.get('nets'), m.get('at'))
        elif what == 'clear':
            clear(board)
            pcbnew.Refresh()
        elif what == 'again':
            clear(board)
            wx.CallAfter(self.check)
        elif what == 'full':
            self.open_full()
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

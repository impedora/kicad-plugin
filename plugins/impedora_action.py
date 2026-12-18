# Impedora Board check, as a KiCad PCB editor action (toolbar button and Tools > External Plugins).
# Saves a copy of the board as it is in the editor (unsaved changes included) to a temp folder and reads the
# project file next to the board for netclass targets. Then it checks the board in a window beside the
# editor (panel.py: the checks run in KiCad's web view, offline) or, where this KiCad has no usable web
# view, opens the hand-off page (handoff.py) in the browser. KiCad 7 to 10 (the SWIG plugin system,
# which KiCad 11 removes).
import os
import pathlib
import shutil
import tempfile
import webbrowser

import pcbnew
import wx

from .handoff import schematic_files, write_page


def _board_text(board):
    """The board as it is in the editor: saved to a temp copy, so unsaved edits are checked too."""
    tmp = tempfile.mkdtemp(prefix='impedora-')
    copy = os.path.join(tmp, 'board.kicad_pcb')
    try:
        # aSkipSettings=True: write only the board, never re-point or rewrite the project's settings.
        pcbnew.SaveBoard(copy, board, True)
        with open(copy, encoding='utf-8') as f:
            return f.read()
    except Exception:
        path = board.GetFileName()
        if path and os.path.exists(path):
            with open(path, encoding='utf-8') as f:
                return f.read()
        raise
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


class ImpedoraBoardCheck(pcbnew.ActionPlugin):
    def defaults(self):
        self.name = 'Impedora Board check'
        self.category = 'Verify'
        self.description = 'Check impedance, return paths, via stubs, loss and first-board mistakes, inside KiCad. Nothing is uploaded.'
        self.show_toolbar_button = True
        self.icon_file_name = os.path.join(os.path.dirname(__file__), 'icon.png')
        self.dark_icon_file_name = self.icon_file_name

    def Run(self):
        try:
            from . import panel
            use_panel = panel.available()
        except Exception:
            use_panel = False
        if use_panel:
            try:
                panel.open_panel(read_with_path, _open_in_browser)
                return
            except Exception:
                pass  # The window could not be made: the browser still works.
        _open_in_browser()


def _read():
    """The board as it is in the editor: its text, its file name and its project file, if any."""
    pcb, name, pro, _ = read_with_path()
    return pcb, name, pro


def read_with_path():
    """As _read, and the board's path on disk ('' for a board never saved)."""
    board = pcbnew.GetBoard()
    path = board.GetFileName()
    name = os.path.basename(path) if path else 'untitled.kicad_pcb'
    pcb = _board_text(board)
    pro = None
    if path:
        pro_path = os.path.splitext(path)[0] + '.kicad_pro'
        if os.path.exists(pro_path):
            with open(pro_path, encoding='utf-8') as f:
                pro = f.read()
    return pcb, name, pro, path or ''


def _open_in_browser():
    """The full Board check on impedora.com, handed the board by a local page (nothing is uploaded)."""
    try:
        pcb, name, pro, path = read_with_path()
    except Exception as e:
        wx.MessageBox(f'Could not read the board: {e}\n\nSave it (Ctrl+S) and try again.', 'Impedora Board check', wx.OK | wx.ICON_ERROR)
        return
    ignores = None
    ign = path[:-len('.kicad_pcb')] + '.impedora.json' if path.lower().endswith('.kicad_pcb') else ''
    if ign and os.path.exists(ign):
        with open(ign, encoding='utf-8') as f:
            ignores = f.read()
    page = write_page(pcb, name, pro, ignores=ignores, sch=schematic_files(path, pcb))
    webbrowser.open(pathlib.Path(page).as_uri())

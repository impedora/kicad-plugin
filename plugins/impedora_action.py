# Impedora Board check, as a KiCad PCB editor action (toolbar button and Tools > External Plugins).
# Saves a copy of the board as it is in the editor (unsaved changes included) to a temp folder, reads the
# project file next to the board for netclass targets, and opens the hand-off page (handoff.py) in the
# browser. KiCad 7 to 10 (the SWIG plugin system, which KiCad 11 removes).
import os
import pathlib
import shutil
import tempfile
import webbrowser

import pcbnew
import wx

from .handoff import write_page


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
        self.description = 'Check impedance, return paths, via stubs, loss and first-board mistakes in your browser. Nothing is uploaded.'
        self.show_toolbar_button = True
        self.icon_file_name = os.path.join(os.path.dirname(__file__), 'icon.png')
        self.dark_icon_file_name = self.icon_file_name

    def Run(self):
        board = pcbnew.GetBoard()
        path = board.GetFileName()
        name = os.path.basename(path) if path else 'untitled.kicad_pcb'
        try:
            pcb = _board_text(board)
        except Exception as e:
            wx.MessageBox(f'Could not read the board: {e}\n\nSave it (Ctrl+S) and try again.', 'Impedora Board check', wx.OK | wx.ICON_ERROR)
            return
        pro = None
        if path:
            pro_path = os.path.splitext(path)[0] + '.kicad_pro'
            if os.path.exists(pro_path):
                with open(pro_path, encoding='utf-8') as f:
                    pro = f.read()
        page = write_page(pcb, name, pro)
        webbrowser.open(pathlib.Path(page).as_uri())

# Impedora Board check for KiCad: registers the PCB editor action (impedora_action.py).
try:
    from .impedora_action import ImpedoraBoardCheck
    ImpedoraBoardCheck().register()
except Exception as e:  # pragma: no cover - only inside KiCad
    import logging
    logging.getLogger(__name__).exception('Impedora Board check could not register: %s', e)

# serial.py - text output over the USB serial connection (shown in the editor console).

from espbits import _trace, _fmt


def write_line(text):
    """Writes a line of text."""
    text = str(text)
    _trace.rec("serial", text)
    print(text)


def write_value(name, value):
    """Writes name:value."""
    write_line(str(name) + ":" + _fmt.num(value))

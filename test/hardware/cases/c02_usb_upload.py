# c02_usb_upload.py - Download over USB with the real editor and the browser's own Web Serial.
"""USB upload through the real product path."""
import suite
import hwlib
import editor

R = hwlib.RESULTS


@suite.case("usb.download", "editor Download over Web Serial: runtime + program, skip on the second", "usb")
def usb_download(board):
    ed = editor.Editor()
    try:
        ed.open('basic.showString("Hi")\n')
        t0 = __import__("time").time()
        ed.download()
        ed.wait_console("Board console \\(running\\)", 240)
        first = __import__("time").time() - t0
        R.add("usb.download.first", "INFO", "first Download %.1f s" % first, seconds=first, notices=ed.notices()[-4:])
        print(ed.console_text()[-600:])
    finally:
        ed.close()

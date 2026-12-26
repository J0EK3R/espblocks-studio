# _fmt.py - text formatting shared by the API modules.


def num(v):
    """Formats a number like JavaScript: integers without decimals, else 12 digits."""
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if v != v:
        return "NaN"
    if v in (float("inf"), float("-inf")):
        return "Infinity" if v > 0 else "-Infinity"
    if v == int(v) and abs(v) < 1e15:
        return str(int(v))
    return "%.12g" % v

# conftest.py - pytest set-up: puts the runtime and the fakes on sys.path.
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
for p in (os.path.join(HERE, "progs"), os.path.join(HERE, "fakes_cpython"), os.path.join(HERE, "fakes"),
          HERE, os.path.join(HERE, "..")):
    if p not in sys.path:
        sys.path.insert(0, p)

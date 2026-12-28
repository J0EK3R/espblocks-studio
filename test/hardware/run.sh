#!/bin/sh
# run.sh - ships the suite (and with SHIP_SITE=1 the built editor) to the machine the board is plugged into, runs it
# there and copies the results back.
#
#   ESPB_HW_SSH='ssh user@host'  command that runs a shell command line on that machine (stdin is passed on); unset = run here
#   ESPB_HW_DIR=~/espblocks-bench folder on that machine (venv/, site/, wifi.conf)
#   ESPB_HW_RESULTS=./out         where the logs, shots and results.jsonl are copied to on this machine
#   usage: run.sh [SHIP_SITE=1] <run_suite arguments>      e.g.  run.sh basics   or   run.sh list
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
REPO=$(cd "$HERE/../.." && pwd)

DIR=${ESPB_HW_DIR:-'$HOME/espblocks-bench'}
RESULTS=${ESPB_HW_RESULTS:-$HERE/out}
run_remote() { if [ -n "$ESPB_HW_SSH" ]; then $ESPB_HW_SSH "$1"; else sh -c "$1"; fi; }

# the suite itself (small); the site only when asked (30 MB)
tar c -C "$HERE" --exclude=out --exclude=__pycache__ . | run_remote "mkdir -p $DIR/suite && tar x -C $DIR/suite"
if [ -n "$SHIP_SITE" ]; then
  tar c -C "$REPO/built" packaged | run_remote "rm -rf $DIR/site && mkdir -p $DIR/site && tar x -C $DIR/site"
fi
OUT="$DIR/out/$(date +%Y%m%d-%H%M%S)"
set +e
run_remote "mkdir -p $OUT && cd $DIR/suite && ESPB_HW_OUT=$OUT ${ESPB_HW_PYTHON:-\$HOME/.pwvenv/bin/python} run_suite.py $*"
RC=$?
mkdir -p "$RESULTS"
run_remote "tar c -C $OUT ." | tar x -C "$RESULTS"
exit $RC

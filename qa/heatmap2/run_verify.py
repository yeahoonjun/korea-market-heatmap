"""Run qa/heatmap/verify.py unchanged, but with the live build on this worktree's dev Worker (port $HM_PORT, default 8806).
usage: run_verify.py [snapshot|live]"""
import sys, runpy
sys.path.insert(0, str(__import__('pathlib').Path(__file__).resolve().parents[1] / 'heatmap'))
import common
import os; common.LIVE_URL = 'http://127.0.0.1:%s/' % os.environ.get('HM_PORT', '8806')
common.BUILDS['live'] = common.LIVE_URL
runpy.run_path(str(__import__('pathlib').Path(__file__).resolve().parents[1] / 'qa/heatmap/verify.py'), run_name='__main__')

"""Standalone entry point for the bundled, offline materials-ja-en verifier."""
import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from materials_ja_en.fidelity import main

if __name__ == "__main__":
    raise SystemExit(main())

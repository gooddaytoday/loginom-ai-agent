from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "fixtures" / "stage3"))

from sum_oracle import main


if __name__ == "__main__":
    main(Path(__file__).resolve().parent)

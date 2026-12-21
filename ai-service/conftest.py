import os
import sys
from pathlib import Path

# Keep unit tests offline and independent of a local developer .env key.
os.environ["MEDITRACE_DISABLE_DOTENV"] = "1"

sys.path.insert(0, str(Path(__file__).resolve().parent))
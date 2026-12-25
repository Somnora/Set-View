"""
SetView -> Unreal Engine 5.8 Handoff Importer (Root Launcher)
--------------------------------------------------------------
Runs Content/Python/import_setview.py from the repository root, and makes
`import import_setview` work from here too.

The importer is loaded from its file path under a private module name. The
old launcher did `from import_setview import ...` after putting Content/Python
on sys.path, but when this file was itself imported as `import_setview` (the
repository root on sys.path, as in an Unreal project whose Python path includes
the project folder), that line found this half-initialised module in
sys.modules and failed with a circular ImportError.

    python3 import_setview.py scene.setview.json [-v]
"""

import importlib.util
import os
import sys

_IMPL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "Content", "Python", "import_setview.py")
_IMPL_NAME = "_setview_content_import_setview"


def _load_impl():
    existing = sys.modules.get(_IMPL_NAME)
    if existing is not None:
        return existing
    spec = importlib.util.spec_from_file_location(_IMPL_NAME, _IMPL_PATH)
    if spec is None or spec.loader is None:
        raise ImportError(f"cannot load the SetView importer from {_IMPL_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[_IMPL_NAME] = module
    try:
        spec.loader.exec_module(module)
    except BaseException:
        sys.modules.pop(_IMPL_NAME, None)
        raise
    return module


_impl = _load_impl()

# Re-export every public name, so this module is a drop-in for the real one.
__all__ = [name for name in vars(_impl) if not name.startswith("_")]
globals().update({name: getattr(_impl, name) for name in __all__})


if __name__ == "__main__":
    _impl.main()

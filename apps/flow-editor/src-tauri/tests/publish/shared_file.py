"""Files that a test writes and removes while a stand-in looks at them."""
import time


def read(file, may_be_empty=True):
    """What is in a file, or none when it is not there. It is read once, without asking first whether it is there: it
    may go away in between. Windows refuses one that is just being removed, and one that is just being written may
    be empty: neither says that it is not there, so it is read again."""
    end = time.monotonic() + 10
    while True:
        try:
            text = file.read_text("utf-8")
            if text or may_be_empty:
                return text
            why = ValueError(f"{file.name} stays empty")
        except FileNotFoundError:
            return None
        except PermissionError as e:
            why = e
        if time.monotonic() > end:
            raise why
        time.sleep(0.01)


def stand_still(home, name, meant=lambda text: True, may_be_empty=False):
    """Waits for as long as the file `name` is there and means this one."""
    while (text := read(home / name, may_be_empty)) is not None and meant(text):
        (home / "paused").touch()
        time.sleep(0.01)

"""Darwin clonefile(2) adapter, one process per cold data root."""
import ctypes
import os
import stat
import sys

libc = ctypes.CDLL(None, use_errno=True)
CLONE_NOFOLLOW = 1
COPYFILE_METADATA = 7  # ACL, stat and extended attributes
COPYFILE_DATA = 1 << 3
COPYFILE_EXCL = 1 << 17
COPYFILE_NOFOLLOW = 3 << 18
active = {path + suffix for path in sys.stdin.buffer.read().split(b'\0') if path
          for suffix in (b'', b'-wal', b'-shm', b'-journal')}


def copyfile(source, dest, flags=COPYFILE_METADATA):
    if libc.copyfile(source, dest, None, flags | COPYFILE_NOFOLLOW):
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code), source)


def same_bytes(source, old):
    def nofollow(path, flags):
        return os.open(path, flags | os.O_NOFOLLOW | os.O_NONBLOCK)

    with open(source, 'rb', opener=nofollow) as a, open(old, 'rb', opener=nofollow) as b:
        while True:
            chunk = a.read(1024 * 1024)
            if chunk != b.read(1024 * 1024):
                return False
            if not chunk:
                return True


def copy_tree(source, dest, basis):
    reused = 0
    with os.scandir(source) as entries:
        for entry in entries:
            path = entry.path
            target = os.path.join(dest, entry.name)
            old = os.path.join(basis, entry.name) if basis else None
            try:
                prior = os.lstat(old) if old else None
            except FileNotFoundError:
                prior = None
            current = entry.stat(follow_symlinks=False)
            if stat.S_ISDIR(current.st_mode):
                os.mkdir(target, 0o700)
                previous = old if prior and stat.S_ISDIR(prior.st_mode) else None
                reused += copy_tree(path, target, previous)
                continue
            if stat.S_ISREG(current.st_mode):
                # Never clone from the watched source: APFS would emit a change event.
                if (path not in active and prior and stat.S_ISREG(prior.st_mode) and prior.st_nlink == 1
                        and current.st_size == prior.st_size
                        and same_bytes(path, old) and libc.clonefile(old, target, CLONE_NOFOLLOW) == 0):
                    if not prior.st_mode & stat.S_IWUSR:
                        os.chmod(target, 0o600, follow_symlinks=False)
                    copyfile(path, target)
                    reused += current.st_size
                    continue
            elif not stat.S_ISLNK(current.st_mode):
                raise ValueError('Unsupported file in cold backup')
            copyfile(path, target, COPYFILE_METADATA | COPYFILE_DATA | COPYFILE_EXCL)
    copyfile(source, dest)
    return reused


print(copy_tree(*map(os.fsencode, sys.argv[1:])))

"""Isolated pipe-to-C-ABI adapter. No agent, provider, tool or credential logic."""
import ctypes
import json
import os
import resource
import select
import sys

# Go's bounded internal envelope can expand HTML characters in valid prompts.
MAX_COMMAND = 512 * 1024


def emit(value):
    print(json.dumps(value, ensure_ascii=True, separators=(",", ":")), flush=True)


def main():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    library = ctypes.CDLL(sys.argv[1])
    library.pi_abi_version.argtypes = []
    library.pi_abi_version.restype = ctypes.c_uint32
    if library.pi_abi_version() != 1:
        raise ValueError("unsupported ABI")
    library.pi_create.argtypes = []
    library.pi_create.restype = ctypes.c_uint64
    library.pi_send.argtypes = [ctypes.c_uint64, ctypes.c_char_p]
    library.pi_send.restype = ctypes.c_int32
    library.pi_poll.argtypes = [ctypes.c_uint64]
    # c_char_p would copy and lose the allocation that pi_string_free owns.
    library.pi_poll.restype = ctypes.c_void_p
    library.pi_string_free.argtypes = [ctypes.c_void_p]
    library.pi_string_free.restype = None
    library.pi_destroy.argtypes = [ctypes.c_uint64]
    library.pi_destroy.restype = None
    handle = library.pi_create()
    if not handle:
        raise ValueError("session unavailable")
    try:
        emit({"ready": 1})
        buffered = bytearray()
        while True:
            pointer = library.pi_poll(handle)
            if not pointer:
                raise ValueError("poll failed")
            try:
                events = json.loads(ctypes.string_at(pointer))
            finally:
                library.pi_string_free(pointer)
            if not isinstance(events, list):
                raise ValueError("invalid events")
            for event in events:
                emit({"event": event})
            readable, _, _ = select.select([sys.stdin.fileno()], [], [], 0.02)
            if not readable:
                continue
            chunk = os.read(sys.stdin.fileno(), 65536)
            if not chunk:
                return
            buffered.extend(chunk)
            while b"\n" in buffered:
                line, _, buffered = buffered.partition(b"\n")
                if len(line) > MAX_COMMAND:
                    raise ValueError("command too large")
                frame = json.loads(line)
                command = json.dumps(frame["command"], ensure_ascii=True, separators=(",", ":")).encode()
                accepted = library.pi_send(handle, command) == 1
                emit({"ack": frame["id"], "accepted": accepted})
            if len(buffered) > MAX_COMMAND:
                raise ValueError("command too large")
    finally:
        library.pi_destroy(handle)


try:
    main()
except Exception:
    # Neither dynamic-loader paths nor native inputs/credentials belong in logs.
    emit({"fatal": "Native runtime unavailable"})
    sys.exit(1)

#!/usr/bin/env python3
"""Copy selected top-level definitions verbatim out of an upstream WLED .cpp file.

Some WLED source files (util.cpp, json.cpp, led.cpp) mix the bits the effect
engine needs (getVal, beat88, perlin noise, deserializeSegment, ...) with
network / filesystem / ESP-IDF code that can't build for WebAssembly. Instead
of patching them, build.sh lifts the needed definitions out unchanged.

usage: extract.py SRC OUT SPEC...
  SPEC = fn:NAME          the top-level definition whose head contains "NAME("
                          (all overloads with that name are taken)
       | ns:              the anonymous "namespace {" block
       | range:START:END  the lines from the first one starting with START up
                          to (not including) the first later one starting with END
"""
import re
import sys


def strip_code(src):
    """Same length as src, with comments / string / char literals blanked out,
    so brace counting can't be fooled by them."""
    out = list(src)
    i, n = 0, len(src)
    while i < n:
        c = src[i]
        if src.startswith("//", i):
            j = src.find("\n", i)
            j = n if j < 0 else j
            for k in range(i, j):
                out[k] = " "
            i = j
        elif src.startswith("/*", i):
            j = src.find("*/", i + 2)
            j = n if j < 0 else j + 2
            for k in range(i, j):
                if out[k] != "\n":
                    out[k] = " "
            i = j
        elif src.startswith('R"', i) and (i == 0 or not (src[i - 1].isalnum() or src[i - 1] == "_")):
            m = re.match(r'R"([^(]*)\(', src[i:])
            end = src.find(")" + m.group(1) + '"', i)
            end = n if end < 0 else end + len(m.group(1)) + 2
            for k in range(i, end):
                if out[k] != "\n":
                    out[k] = " "
            i = end
        elif c == '"' or c == "'":
            j = i + 1
            while j < n and src[j] != c:
                j += 2 if src[j] == "\\" else 1
            for k in range(i + 1, min(j, n)):
                out[k] = " "
            i = j + 1
        else:
            i += 1
    return "".join(out)


def top_level_blocks(src, code):
    """Yield (head_start, end) for every top-level {...} block; head_start is
    the start of the line after the previous top-level construct."""
    depth, last_end, i = 0, 0, 0
    start = None
    for i, c in enumerate(code):
        if c == "{":
            if depth == 0:
                start = i
            depth += 1
        elif c == "}":
            depth -= 1
            if depth == 0:
                end = i + 1
                if end < len(code) and code[end] == ";":
                    end += 1
                yield last_end, start, end
                last_end = end
        elif c == ";" and depth == 0:
            last_end = i + 1


def head_lines(src, head_start, brace):
    """The declaration head of a block: lines directly above the brace,
    stopping at preprocessor lines / blank lines / comments."""
    seg = src[head_start:brace]
    lines = seg.split("\n")
    # walk back from the brace while lines look like part of a declaration
    keep = []
    for ln in reversed(lines):
        s = ln.strip()
        if s.startswith("#") or (s == "" and keep and keep[-1].strip() != ""):
            break
        if s.startswith("//") or s.startswith("*") or s.startswith("/*"):
            break
        keep.append(ln)
    keep.reverse()
    text = "\n".join(keep)
    return brace - len(text), text


def main():
    if len(sys.argv) < 4:
        print(__doc__)
        sys.exit(2)
    path, outpath, specs = sys.argv[1], sys.argv[2], sys.argv[3:]
    src = open(path, encoding="utf-8").read()
    code = strip_code(src)
    blocks = list(top_level_blocks(src, code))
    parts = []
    for spec in specs:
        kind, _, arg = spec.partition(":")
        found = 0
        if kind == "fn":
            pat = re.compile(r"(^|[\s*&:])" + re.escape(arg) + r"\s*\(")
            for hs, brace, end in blocks:
                hstart, head = head_lines(src, hs, brace)
                if pat.search(strip_code(head)) and "=" not in head.split("(")[0]:
                    parts.append(f"// ---- {arg} ({path.split('/')[-1]})\n" + src[hstart:end] + "\n")
                    found += 1
        elif kind == "ns":
            for hs, brace, end in blocks:
                hstart, head = head_lines(src, hs, brace)
                if re.fullmatch(r"\s*namespace\s*", head):
                    parts.append(src[hstart:end] + "\n")
                    found += 1
        elif kind == "range":
            a, _, b = arg.partition(":")
            lines = src.split("\n")
            ia = next((i for i, l in enumerate(lines) if l.startswith(a)), None)
            ib = next((i for i, l in enumerate(lines) if ia is not None and i > ia and l.startswith(b)), None)
            if ia is not None and ib is not None:
                parts.append(f"// ---- lines '{a}' .. '{b}' ({path.split('/')[-1]})\n" + "\n".join(lines[ia:ib]) + "\n")
                found = 1
        if not found:
            print(f"extract.py: {spec} not found in {path}", file=sys.stderr)
            sys.exit(1)
    with open(outpath, "a", encoding="utf-8") as f:
        f.write("\n".join(parts))


if __name__ == "__main__":
    main()
